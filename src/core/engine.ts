import type {
  AnalysisResult,
  AnalysisSummary,
  ColumnMapping,
  DailyTimelineBucket,
  EngineConfig,
  RiskTier,
  RuleId,
  ScanProgressEvent,
  ScoredTransaction,
} from './types.ts';
import type { EngineApi, NormalizedLedgerDataset } from './contracts.ts';
import {
  buildAdjacencyIndex,
  getScreeningListsMeta,
  normalizeRecords,
} from './dataLayer.ts';
import { createEngineConfig } from './schema.ts';
import { ENGINE_VERSION } from './version.ts';
import { DEFAULT_RULES, getEffectiveRules } from './rules/registry.ts';
import { runAllRules } from './rules/runRules.ts';
import { computeEntityGraphFeatures } from './graph/features.ts';
import { runIsolationForest } from './ml/isolationForest.ts';
import {
  classifyRiskTier,
  computeExactMarginalAttributions,
  hasSanctionsRuleHit,
  pickPrimaryTypology,
  round2,
} from './score/noisyOr.ts';
import { buildEntityAlerts } from './score/entityRollup.ts';
import { simulateThresholdWhatIf } from './score/whatIf.ts';
import { buildEgoGraph } from './graph/egoGraph.ts';
import { evaluatePredictions } from './eval/evaluation.ts';
import { generateDemoLedger } from './demo/generator.ts';

function emptyTierCounts(): Record<RiskTier, number> {
  return {
    CRITICAL: 0,
    HIGH: 0,
    MEDIUM: 0,
    LOW: 0,
  };
}

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

export function analyzeNormalizedLedger(
  normalized: NormalizedLedgerDataset,
  config?: Partial<EngineConfig>,
  onProgress?: (ev: ScanProgressEvent) => void,
  inputSha256?: string
): AnalysisResult {
  const startedAt = nowMs();
  const resolvedConfig = createEngineConfig(config);
  const { transactions, entityAddresses, quality } = normalized;
  const totalRows = transactions.length;

  onProgress?.({
    phase: 'INDEXING',
    percent: 20,
    message: `Building CSR adjacency index for ${entityAddresses.length} entities...`,
    processedRows: 0,
    totalRows,
  });

  const adj = buildAdjacencyIndex(transactions, entityAddresses);

  onProgress?.({
    phase: 'EVALUATING_RULES',
    percent: 45,
    message: `Evaluating 19 causal AML detection rules across ${totalRows} transactions...`,
    processedRows: 0,
    totalRows,
  });

  const ruleRun = runAllRules(transactions, adj, resolvedConfig);

  onProgress?.({
    phase: 'GRAPH_ANOMALY',
    percent: 70,
    message: 'Computing graph features and running seeded Isolation Forest...',
    processedRows: totalRows,
    totalRows,
  });

  const entityFeatures = computeEntityGraphFeatures(transactions, adj);
  const isolation = runIsolationForest(entityFeatures, resolvedConfig);

  onProgress?.({
    phase: 'SCORING',
    percent: 88,
    message: 'Computing exact Noisy-OR attributions and entity alert rollups...',
    processedRows: totalRows,
    totalRows,
  });

  const txTierCounts = emptyTierCounts();
  const typologyCounts: Record<string, number> = {};
  const ruleHitCounts: Partial<Record<RuleId, number>> = {};
  const dailyMap = new Map<string, DailyTimelineBucket>();
  let totalVolumeUsd = 0;

  const scoredTransactions: ScoredTransaction[] = new Array(totalRows);

  for (let i = 0; i < totalRows; i++) {
    const tx = transactions[i];
    const { probability, score, hits } = computeExactMarginalAttributions(
      ruleRun.hitsByTx[i]
    );
    const isSanctioned = hasSanctionsRuleHit(hits);
    const riskLevel = classifyRiskTier(score, resolvedConfig.tierThresholds, isSanctioned);
    const primaryTypology = pickPrimaryTypology(hits);

    const fromAnom = isolation.scores[tx.fromId] ?? 0;
    const toAnom = isolation.scores[tx.toId] ?? 0;
    const anomalyScore = Math.max(fromAnom, toAnom);
    const isAnomalyFlagged =
      resolvedConfig.enableIsolationForest &&
      (isolation.flagged[tx.fromId] === 1 || isolation.flagged[tx.toId] === 1);

    scoredTransactions[i] = {
      tx,
      score,
      probability,
      riskLevel,
      primaryTypology,
      hits,
      anomalyScore,
      isAnomalyFlagged,
    };

    totalVolumeUsd += tx.effectiveUsd;
    txTierCounts[riskLevel]++;

    if (hits.length > 0) {
      typologyCounts[primaryTypology] = (typologyCounts[primaryTypology] ?? 0) + 1;
      for (let h = 0; h < hits.length; h++) {
        const rid = hits[h].ruleId;
        ruleHitCounts[rid] = (ruleHitCounts[rid] ?? 0) + 1;
      }
    }

    const dayKey = tx.isoDate.slice(0, 10);
    let bucket = dailyMap.get(dayKey);
    if (!bucket) {
      bucket = {
        date: dayKey,
        totalUsd: 0,
        flaggedUsd: 0,
        txCount: 0,
        alertTxCount: 0,
      };
      dailyMap.set(dayKey, bucket);
    }
    bucket.totalUsd += tx.effectiveUsd;
    bucket.txCount++;
    if (riskLevel === 'CRITICAL' || riskLevel === 'HIGH') {
      bucket.flaggedUsd += tx.effectiveUsd;
      bucket.alertTxCount++;
    }
  }

  const dailyTimeline = Array.from(dailyMap.values())
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((b) => ({
      ...b,
      totalUsd: round2(b.totalUsd),
      flaggedUsd: round2(b.flaggedUsd),
    }));

  const entityAlerts = buildEntityAlerts(
    scoredTransactions,
    adj,
    entityFeatures,
    isolation,
    resolvedConfig
  );

  const entityTierCounts = emptyTierCounts();
  for (let i = 0; i < entityAlerts.length; i++) {
    entityTierCounts[entityAlerts[i].riskLevel]++;
  }

  const evaluation = evaluatePredictions(
    scoredTransactions,
    quality,
    resolvedConfig.tierThresholds,
    resolvedConfig.seed
  );

  const durationMs = Math.max(0, Math.round((nowMs() - startedAt) * 100) / 100);

  const summary: AnalysisSummary = {
    engineVersion: ENGINE_VERSION,
    analyzedAtIso: new Date().toISOString(),
    durationMs,
    inputSha256,
    config: resolvedConfig,
    thresholds: resolvedConfig.tierThresholds,
    totalTransactions: totalRows,
    totalEntities: entityAlerts.length,
    totalVolumeUsd: round2(totalVolumeUsd),
    txTierCounts,
    entityTierCounts,
    typologyCounts,
    ruleHitCounts,
    dailyTimeline,
    listsMeta: getScreeningListsMeta(),
    truncationWarnings: ruleRun.truncationWarnings,
  };

  onProgress?.({
    phase: 'COMPLETE',
    percent: 100,
    message: `Scan complete: ${totalRows} transactions, ${entityAlerts.length} entities.`,
    processedRows: totalRows,
    totalRows,
  });

  return {
    summary,
    quality,
    transactions: scoredTransactions,
    entityAlerts,
    evaluation,
  };
}

export function analyzeRawRecords(
  rawRows: Record<string, unknown>[],
  options?: {
    mapping?: Partial<ColumnMapping>;
    config?: Partial<EngineConfig>;
    onProgress?: (ev: ScanProgressEvent) => void;
    inputSha256?: string;
  }
): AnalysisResult {
  options?.onProgress?.({
    phase: 'NORMALISING',
    percent: 10,
    message: `Normalizing ${rawRows.length} raw records...`,
    processedRows: 0,
    totalRows: rawRows.length,
  });

  const normalized = normalizeRecords(
    rawRows,
    options?.mapping,
    options?.config?.fxRates
  );

  return analyzeNormalizedLedger(
    normalized,
    options?.config,
    options?.onProgress,
    options?.inputSha256
  );
}

export {
  DEFAULT_RULES,
  getEffectiveRules,
  simulateThresholdWhatIf,
  buildEgoGraph,
  generateDemoLedger,
};

export const ENGINE: EngineApi = {
  DEFAULT_RULES,
  getEffectiveRules,
  analyzeNormalizedLedger,
  analyzeRawRecords,
  simulateThresholdWhatIf,
  buildEgoGraph,
  generateDemoLedger,
};
