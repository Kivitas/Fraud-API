import type {
  EngineConfig,
  EntityAlert,
  EntityGraphFeatures,
  RuleHit,
  RuleId,
  ScoredTransaction,
} from '../types.ts';
import type { LedgerAdjacencyIndex } from '../contracts.ts';
import type { IsolationForestResult } from '../ml/isolationForest.ts';
import { severityRank } from '../rules/registry.ts';
import {
  classifyRiskTier,
  clampProb,
  computeNoisyOrProbability,
  hasSanctionsRuleHit,
  round2,
} from './noisyOr.ts';

const UNSUPERVISED_TYPOLOGY = 'Unsupervised Graph Anomaly';

function computeEntityTypologyProbability(
  hits: readonly RuleHit[],
  ifWeight: number
): number {
  const maxByTypology = new Map<string, number>();
  for (let i = 0; i < hits.length; i++) {
    const h = hits[i];
    const prev = maxByTypology.get(h.typology) ?? 0;
    if (h.weight > prev) maxByTypology.set(h.typology, h.weight);
  }
  const factors = Array.from(maxByTypology.values());
  if (ifWeight > 0) factors.push(clampProb(ifWeight));
  return computeNoisyOrProbability(factors);
}

/**
 * Aggregates scored transactions and unsupervised Isolation Forest signals
 * into entity-level alerts. Combines max rule weight per distinct typology
 * via Noisy-OR plus optional IF anomaly weight cap.
 */
export function buildEntityAlerts(
  scoredTransactions: readonly ScoredTransaction[],
  adj: LedgerAdjacencyIndex,
  entityFeatures: readonly EntityGraphFeatures[],
  isolation: IsolationForestResult,
  config: EngineConfig
): EntityAlert[] {
  const numEntities = adj.numEntities;
  const txIdxsByEntity: number[][] = new Array(numEntities);
  const flaggedCountByEntity = new Int32Array(numEntities);
  const bestHitByEntityRule: (Map<RuleId, RuleHit> | undefined)[] = new Array(numEntities);

  for (let i = 0; i < scoredTransactions.length; i++) {
    const st = scoredTransactions[i];
    const fromId = st.tx.fromId;
    const toId = st.tx.toId;
    const isFlagged = st.riskLevel !== 'LOW';

    const attach = (entityId: number): void => {
      if (entityId < 0 || entityId >= numEntities) return;
      let list = txIdxsByEntity[entityId];
      if (!list) {
        list = [];
        txIdxsByEntity[entityId] = list;
      }
      list.push(st.tx.idx);
      if (isFlagged) flaggedCountByEntity[entityId]++;

      if (st.hits.length > 0) {
        let hitMap = bestHitByEntityRule[entityId];
        if (!hitMap) {
          hitMap = new Map<RuleId, RuleHit>();
          bestHitByEntityRule[entityId] = hitMap;
        }
        for (let hIdx = 0; hIdx < st.hits.length; hIdx++) {
          const hit = st.hits[hIdx];
          const prev = hitMap.get(hit.ruleId);
          if (!prev || hit.weight > prev.weight) {
            hitMap.set(hit.ruleId, hit);
          }
        }
      }
    };

    attach(fromId);
    if (toId !== fromId) attach(toId);
  }

  const alerts: EntityAlert[] = [];

  for (let eid = 0; eid < numEntities; eid++) {
    const isSynthetic = adj.isSyntheticEntity[eid] === 1;
    const hitMap = bestHitByEntityRule[eid];
    const hasRuleHits = hitMap !== undefined && hitMap.size > 0;

    // Include all non-synthetic entities; include synthetic entities ONLY if they triggered a rule
    if (isSynthetic && !hasRuleHits) continue;

    const rawHits = hitMap ? Array.from(hitMap.values()) : [];
    const ifWeight =
      config.enableIsolationForest && isolation.flagged[eid] === 1
        ? isolation.ifWeights[eid]
        : 0;

    const entityProb = computeEntityTypologyProbability(rawHits, ifWeight);
    const score = round2(entityProb * 100);
    const isSanctionedHit = hasSanctionsRuleHit(rawHits);
    const riskLevel = classifyRiskTier(score, config.tierThresholds, isSanctionedHit);

    // Exact marginal leave-one-out deltaScore on entity typology-max Noisy-OR
    const entityHits: RuleHit[] = rawHits.map((hit, idx) => {
      const others = rawHits.filter((_, j) => j !== idx);
      const probWithout = computeEntityTypologyProbability(others, ifWeight);
      return {
        ...hit,
        deltaScore: round2((entityProb - probWithout) * 100),
      };
    });

    entityHits.sort(
      (a, b) =>
        b.deltaScore - a.deltaScore ||
        b.weight - a.weight ||
        severityRank(b.severity) - severityRank(a.severity) ||
        a.ruleId.localeCompare(b.ruleId)
    );

    // Collect typologies ordered by max weight desc
    const typologyMaxWeight = new Map<string, number>();
    for (let i = 0; i < entityHits.length; i++) {
      const h = entityHits[i];
      const prev = typologyMaxWeight.get(h.typology) ?? 0;
      if (h.weight > prev) typologyMaxWeight.set(h.typology, h.weight);
    }
    const typologies = Array.from(typologyMaxWeight.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([name]) => name);

    if (ifWeight > 0) {
      typologies.push(UNSUPERVISED_TYPOLOGY);
    }

    const primaryTypology =
      typologies.length > 0 ? typologies[0] : 'Standard Low Risk';

    const features = entityFeatures[eid];
    const txIdxs = txIdxsByEntity[eid] ?? [];
    const totalVolumeUsd = round2(features.totalInUsd + features.totalOutUsd);

    alerts.push({
      entityId: eid,
      address: adj.entityAddresses[eid],
      score,
      riskLevel,
      typologies,
      primaryTypology,
      triggeredRules: entityHits.map((h) => h.ruleId),
      hits: entityHits,
      txCount: txIdxs.length,
      flaggedTxCount: flaggedCountByEntity[eid],
      totalInUsd: features.totalInUsd,
      totalOutUsd: features.totalOutUsd,
      totalVolumeUsd,
      firstSeenIso:
        features.firstSeenMs > 0 ? new Date(features.firstSeenMs).toISOString() : '',
      lastSeenIso:
        features.lastSeenMs > 0 ? new Date(features.lastSeenMs).toISOString() : '',
      anomalyScore: features.isolationScore,
      isSanctionedHit,
      features,
      txIdxs,
    });
  }

  alerts.sort(
    (a, b) =>
      b.score - a.score ||
      b.totalVolumeUsd - a.totalVolumeUsd ||
      a.address.localeCompare(b.address)
  );

  return alerts;
}
