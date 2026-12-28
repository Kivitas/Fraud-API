import { describe, expect, it } from 'vitest';
import {
  analyzeRawRecords,
  buildEgoGraph,
  DEFAULT_RULES,
  generateDemoLedger,
  simulateThresholdWhatIf,
} from '../../src/core/engine.ts';
import { createEngineConfig } from '../../src/core/schema.ts';
import {
  classifyRiskTier,
  computeExactMarginalAttributions,
  computeNoisyOrProbability,
} from '../../src/core/score/noisyOr.ts';
import type { RawRuleHit } from '../../src/core/rules/registry.ts';
import { runIsolationForest } from '../../src/core/ml/isolationForest.ts';
import { computeEntityGraphFeatures } from '../../src/core/graph/features.ts';
import { computeStronglyConnectedComponents } from '../../src/core/graph/scc.ts';
import { buildAdjacencyIndex, lookupVasp, normalizeRecords } from '../../src/core/dataLayer.ts';

function makeRawHit(
  ruleId: RawRuleHit['ruleId'],
  weight: number,
  severity: RawRuleHit['severity'] = 'HIGH',
  typology = 'Structuring'
): RawRuleHit {
  return {
    ruleId,
    code: ruleId.slice(0, 3),
    name: ruleId,
    typology,
    severity,
    weight,
    regulatorySource: 'Test',
    narrative: `Hit ${ruleId}`,
    supportingTxIdxs: [0],
    supportingTxIds: ['TX-0'],
    involvedEntities: ['A', 'B'],
    metrics: {},
  };
}

describe('Noisy-OR scoring & exact marginal attributions', () => {
  it('computes exact Noisy-OR probabilities and leave-one-out deltaScores', () => {
    expect(computeNoisyOrProbability([])).toBe(0);
    expect(computeNoisyOrProbability([0.5])).toBeCloseTo(0.5, 10);
    expect(computeNoisyOrProbability([0.6, 0.5])).toBeCloseTo(0.8, 10);

    const { probability, score, hits } = computeExactMarginalAttributions([
      makeRawHit('R04_STRUCT_CASH_AGG', 0.75, 'HIGH', 'Structuring'),
      makeRawHit('R19_HIGH_RISK_JURIS', 0.4, 'MEDIUM', 'Jurisdictional Risk'),
    ]);

    // 1 - (0.25 * 0.6) = 0.85
    expect(probability).toBeCloseTo(0.85, 10);
    expect(score).toBe(85);
    expect(hits[0].ruleId).toBe('R04_STRUCT_CASH_AGG');
    expect(hits[0].deltaScore).toBe(45); // 85 - 40
    expect(hits[1].ruleId).toBe('R19_HIGH_RISK_JURIS');
    expect(hits[1].deltaScore).toBe(10); // 85 - 75
  });

  it('forces CRITICAL tier on sanctions rule hits regardless of threshold', () => {
    const thresholds = { critical: 85, high: 60, medium: 35 };
    expect(classifyRiskTier(20, thresholds, true)).toBe('CRITICAL');
    expect(classifyRiskTier(85, thresholds, false)).toBe('CRITICAL');
    expect(classifyRiskTier(60, thresholds, false)).toBe('HIGH');
    expect(classifyRiskTier(35, thresholds, false)).toBe('MEDIUM');
    expect(classifyRiskTier(34.99, thresholds, false)).toBe('LOW');
  });
});

describe('Entity typology rollup & Isolation Forest determinism', () => {
  it('rolls up max weight per distinct typology and excludes clean synthetic entities', () => {
    const rows = [
      {
        tx_id: 'T1',
        timestamp: '2026-12-01T10:00:00Z',
        from: 'ACCT-A',
        to: 'unknown',
        amount: 6000,
        currency: 'USD',
        channel: 'cash',
      },
      {
        tx_id: 'T2',
        timestamp: '2026-12-01T12:00:00Z',
        from: 'ACCT-A',
        to: 'ACCT-B',
        amount: 5500,
        currency: 'USD',
        channel: 'cash',
      },
      {
        tx_id: 'T3',
        timestamp: '2026-12-01T13:00:00Z',
        from: 'ACCT-A',
        to: 'ACCT-B',
        amount: 2000,
        currency: 'USD',
        channel: 'wire',
        country: 'IR',
      },
    ];
    const result = analyzeRawRecords(rows, {
      config: { enableIsolationForest: false },
    });
    const alertA = result.entityAlerts.find((a) => a.address === 'ACCT-A');
    expect(alertA).toBeDefined();
    // Structuring (0.75) + Jurisdictional Risk (0.40) => 1 - (0.25 * 0.60) = 0.85
    expect(alertA!.score).toBe(85);
    expect(alertA!.typologies).toEqual(['Structuring', 'Jurisdictional Risk']);
    // Clean synthetic endpoint from T1 did not trigger rules and should be omitted
    expect(result.entityAlerts.some((a) => a.address.startsWith('anon:'))).toBe(false);
  });

  it('produces deterministic Isolation Forest scores for a fixed seed', () => {
    const rows = generateDemoLedger({ seed: 123, normalCount: 80 });
    const norm1 = normalizeRecords(rows);
    const adj1 = buildAdjacencyIndex(norm1.transactions, norm1.entityAddresses);
    const feat1 = computeEntityGraphFeatures(norm1.transactions, adj1);
    const res1 = runIsolationForest(feat1, createEngineConfig({ seed: 123, enableIsolationForest: true }));

    const norm2 = normalizeRecords(rows);
    const adj2 = buildAdjacencyIndex(norm2.transactions, norm2.entityAddresses);
    const feat2 = computeEntityGraphFeatures(norm2.transactions, adj2);
    const res2 = runIsolationForest(feat2, createEngineConfig({ seed: 123, enableIsolationForest: true }));

    expect(Array.from(res1.scores)).toEqual(Array.from(res2.scores));
    expect(Array.from(res1.flagged)).toEqual(Array.from(res2.flagged));
    expect(Array.from(res1.ifWeights)).toEqual(Array.from(res2.ifWeights));

    const disabled = runIsolationForest(feat2, createEngineConfig({ seed: 123, enableIsolationForest: false }));
    expect(Array.from(disabled.flagged).every((f) => f === 0)).toBe(true);
    expect(Array.from(disabled.ifWeights).every((w) => w === 0)).toBe(true);
  });
});

describe('simulateThresholdWhatIf & buildEgoGraph', () => {
  it('recomputes tier distributions without mutating the original AnalysisResult', () => {
    const result = analyzeRawRecords(generateDemoLedger({ seed: 42, includeGroundTruthLabels: false }));
    const originalTxCounts = { ...result.summary.txTierCounts };
    const originalEntityCounts = { ...result.summary.entityTierCounts };

    const stricter = simulateThresholdWhatIf(result, { critical: 99, high: 90, medium: 70 });
    const looser = simulateThresholdWhatIf(result, { critical: 50, high: 30, medium: 10 });

    expect(result.summary.txTierCounts).toEqual(originalTxCounts);
    expect(result.summary.entityTierCounts).toEqual(originalEntityCounts);
    expect(looser.alertRatePct).toBeGreaterThanOrEqual(stricter.alertRatePct);
  });

  it('extracts 1-hop and 2-hop ego graphs with edge aggregation and node cap', () => {
    const hub = '0xAaBbCcDdEe11';
    const hop1Addr = '0x1122334455Aa';
    const hop2Addr = '0x9988776655Bb';
    const rows = [
      { tx_id: 'E1', timestamp: '2026-12-01T00:00:00Z', from: hub, to: hop1Addr, amount: 1000, currency: 'USD' },
      { tx_id: 'E2', timestamp: '2026-12-01T01:00:00Z', from: hub, to: hop1Addr, amount: 2500, currency: 'USD' },
      { tx_id: 'E3', timestamp: '2026-12-01T02:00:00Z', from: hop1Addr, to: hop2Addr, amount: 500, currency: 'USD' },
    ];
    const result = analyzeRawRecords(rows, { config: { enableIsolationForest: false } });

    const hop1 = buildEgoGraph(result, hub.toLowerCase(), 1);
    expect(hop1.nodes.map((n) => n.id).sort()).toEqual([hop1Addr.toLowerCase(), hub.toLowerCase()]);
    expect(hop1.edges).toHaveLength(1);
    expect(hop1.edges[0].txCount).toBe(2);
    expect(hop1.edges[0].totalUsd).toBe(3500);

    const hop2 = buildEgoGraph(result, hub, 2);
    expect(hop2.nodes.map((n) => n.id).sort()).toEqual([
      hop1Addr.toLowerCase(),
      hop2Addr.toLowerCase(),
      hub.toLowerCase(),
    ]);

    const capped = buildEgoGraph(result, hub, 2, 2);
    expect(capped.nodes).toHaveLength(2);

    const missing = buildEgoGraph(result, '0xdoesnotexist', 1);
    expect(missing.nodes).toEqual([]);
    expect(missing.edges).toEqual([]);
  });
});

describe('Evaluation honesty & zero label leakage', () => {
  it('returns evaluation.available=false on unlabelled ledgers without fabricating metrics', () => {
    const result = analyzeRawRecords(
      generateDemoLedger({ seed: 42, includeGroundTruthLabels: false })
    );
    expect(result.evaluation.available).toBe(false);
    expect(result.evaluation.precision).toBe(0);
    expect(result.evaluation.recall).toBe(0);
    expect(result.evaluation.f1).toBe(0);
    expect(result.evaluation.prCurve).toEqual([]);
    expect(result.evaluation.reasonIfUnavailable).toBeTruthy();
  });

  it('computes consistent confusion matrix, PR-AUC, per-rule precision, and BTL sample on labelled data', () => {
    const result = analyzeRawRecords(
      generateDemoLedger({ seed: 42, includeGroundTruthLabels: true })
    );
    const ev = result.evaluation;
    expect(ev.available).toBe(true);
    expect(ev.tp + ev.fp + ev.tn + ev.fn).toBe(result.summary.totalTransactions);
    expect(ev.prCurve).toHaveLength(25);
    expect(ev.prAuc).toBeGreaterThan(0);
    expect(ev.prAuc).toBeLessThanOrEqual(1);
    expect(ev.precision).toBeGreaterThanOrEqual(0);
    expect(ev.recall).toBeGreaterThanOrEqual(0);
    expect(ev.perRulePrecision.length).toBeGreaterThan(0);
    expect(DEFAULT_RULES).toHaveLength(19);

    for (const idx of ev.btlSampleTxIdxs) {
      const score = result.transactions[idx].score;
      expect(score).toBeGreaterThanOrEqual(result.summary.thresholds.medium - 15);
      expect(score).toBeLessThan(result.summary.thresholds.high);
    }
    expect(ev.btlSampleTxIdxs.length).toBeLessThanOrEqual(50);
  });

  it('guarantees zero tx.label leakage when labels are flipped 0 <-> 1', () => {
    const base = generateDemoLedger({ seed: 77, includeGroundTruthLabels: true, normalCount: 80 });
    const allZero = base.map((r) => ({ ...r, is_fraud: 0 }));
    const allOne = base.map((r) => ({ ...r, is_fraud: 1 }));
    const flipped = base.map((r) => ({ ...r, is_fraud: r.is_fraud === 1 ? 0 : 1 }));

    const rZero = analyzeRawRecords(allZero);
    const rOne = analyzeRawRecords(allOne);
    const rFlip = analyzeRawRecords(flipped);

    const projectTx = (res: typeof rZero) =>
      res.transactions.map((st) => ({
        tx_id: st.tx.tx_id,
        score: st.score,
        probability: st.probability,
        riskLevel: st.riskLevel,
        anomalyScore: st.anomalyScore,
        hits: st.hits.map((h) => ({ ruleId: h.ruleId, weight: h.weight, deltaScore: h.deltaScore })),
      }));

    const projectEntities = (res: typeof rZero) =>
      res.entityAlerts.map((e) => ({
        address: e.address,
        score: e.score,
        riskLevel: e.riskLevel,
        anomalyScore: e.anomalyScore,
        triggeredRules: e.triggeredRules,
      }));

    expect(projectTx(rZero)).toEqual(projectTx(rOne));
    expect(projectTx(rZero)).toEqual(projectTx(rFlip));
    expect(projectEntities(rZero)).toEqual(projectEntities(rOne));
    expect(projectEntities(rZero)).toEqual(projectEntities(rFlip));
  });
});

describe('SCC, VASP screening, and data quality edge cases', () => {
  it('computes strongly connected components iteratively without recursion overflow', () => {
    const norm = normalizeRecords([
      { tx_id: 'S1', timestamp: '2026-12-01T00:00:00Z', from: 'A', to: 'B', amount: 100 },
      { tx_id: 'S2', timestamp: '2026-12-01T01:00:00Z', from: 'B', to: 'C', amount: 100 },
      { tx_id: 'S3', timestamp: '2026-12-01T02:00:00Z', from: 'C', to: 'A', amount: 100 },
      { tx_id: 'S4', timestamp: '2026-12-01T03:00:00Z', from: 'C', to: 'D', amount: 100 },
      { tx_id: 'S5', timestamp: '2026-12-01T04:00:00Z', from: 'unknown', to: 'D', amount: 100 },
      { tx_id: 'S6', timestamp: '2026-12-01T05:00:00Z', from: 'D', to: 'D', amount: 50 },
    ]);
    const adj = buildAdjacencyIndex(norm.transactions, norm.entityAddresses);
    const scc = computeStronglyConnectedComponents(norm.transactions, adj);
    expect(scc.components).toHaveLength(1);
    const cycleAddrs = scc.components[0].map((id) => norm.entityAddresses[id]).sort();
    expect(cycleAddrs).toEqual(['A', 'B', 'C']);
  });

  it('matches known VASP labels and reports rejected, unpriced, and duplicate rows in DataQualityReport', () => {
    const vaspHit = lookupVasp('', 'Coinbase Prime');
    expect(vaspHit).not.toBeNull();
    expect(lookupVasp('', 'NotARealExchangeNameXYZ')).toBeNull();

    const norm = normalizeRecords([
      { tx_id: 'DUP-1', timestamp: '2026-12-01T00:00:00Z', from: 'A', to: 'B', amount: 100, currency: 'USD' },
      { tx_id: 'DUP-1', timestamp: '2026-12-01T01:00:00Z', from: 'A', to: 'B', amount: 50, currency: 'EXOTICTOK' },
      { tx_id: 'BAD-TS', timestamp: '2026-02-30', from: 'A', to: 'B', amount: 100, currency: 'USD' },
      { tx_id: 'BAD-AMT', timestamp: '2026-12-01T02:00:00Z', from: 'A', to: 'B', amount: -5, currency: 'USD' },
    ]);
    expect(norm.quality.totalRawRows).toBe(4);
    expect(norm.quality.validRows).toBe(2);
    expect(norm.quality.rejectedRowsCount).toBe(2);
    expect(norm.quality.unpricedRowsCount).toBe(1);
    expect(norm.quality.unpricedCurrencies).toEqual(['EXOTICTOK']);
    expect(norm.quality.duplicateTxIds).toBe(1);
    expect(norm.quality.qualityScore).toBeLessThan(100);
    expect(norm.quality.warnings.length).toBeGreaterThanOrEqual(3);
  });
});

