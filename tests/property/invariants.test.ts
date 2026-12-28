import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { analyzeRawRecords, generateDemoLedger } from '../../src/core/engine.ts';
import { createSeededRng, seededShuffle } from '../../src/core/prng.ts';
import { computeNoisyOrProbability } from '../../src/core/score/noisyOr.ts';

const BASE_MS = Date.UTC(2026, 10, 1, 0, 0, 0);
const ENTITIES = ['0xa001', '0xa002', '0xa003', '0xa004', '0xa005', '0xa006', '0xa007', '0xa008'];
const CHANNELS = ['transfer', 'cash', 'wire', 'ach', 'p2p', 'bridge', 'swap'] as const;
const COUNTRIES = ['US', 'GB', 'DE', 'IR', 'KP', 'CH', 'SG'] as const;
const CP_TYPES = ['institution', 'individual', 'merchant', 'unknown'] as const;

const txRowArb = fc.record({
  offsetMinutes: fc.integer({ min: 0, max: 60 * 24 * 12 }),
  fromIdx: fc.integer({ min: 0, max: ENTITIES.length - 1 }),
  toIdx: fc.integer({ min: 0, max: ENTITIES.length - 1 }),
  amount: fc.integer({ min: 10, max: 120_000 }),
  channel: fc.constantFrom(...CHANNELS),
  country: fc.constantFrom(...COUNTRIES),
  counterparty_type: fc.constantFrom(...CP_TYPES),
  is_sanctioned: fc.boolean(),
  is_mixer: fc.boolean(),
});

interface TxSpec {
  offsetMinutes: number;
  fromIdx: number;
  toIdx: number;
  amount: number;
  channel: (typeof CHANNELS)[number];
  country: (typeof COUNTRIES)[number];
  counterparty_type: (typeof CP_TYPES)[number];
  is_sanctioned: boolean;
  is_mixer: boolean;
}

function buildDistinctTimestampRows(specs: TxSpec[]): Record<string, unknown>[] {
  return specs.map((s, i) => ({
    tx_id: `PROP-${String(i + 1).padStart(4, '0')}`,
    // Guarantee strictly distinct timestamps across generated rows for permutation invariance
    timestamp: new Date(BASE_MS + (s.offsetMinutes * 1000 + i) * 1000).toISOString(),
    from: ENTITIES[s.fromIdx],
    to: ENTITIES[s.toIdx],
    amount: s.amount,
    currency: 'USD',
    channel: s.channel,
    counterparty_type: s.counterparty_type,
    country: s.country,
    is_sanctioned: s.is_sanctioned ? 'true' : 'false',
    is_mixer: s.is_mixer ? 'true' : 'false',
  }));
}

describe('Property-based engine invariants (fast-check)', () => {
  it('keeps all transaction and entity scores finite in [0, 100] and probabilities in [0, 1]', () => {
    fc.assert(
      fc.property(fc.array(txRowArb, { minLength: 0, maxLength: 40 }), (specs) => {
        const rows = buildDistinctTimestampRows(specs);
        const result = analyzeRawRecords(rows, { config: { seed: 42 } });

        for (const st of result.transactions) {
          expect(Number.isFinite(st.score)).toBe(true);
          expect(st.score).toBeGreaterThanOrEqual(0);
          expect(st.score).toBeLessThanOrEqual(100);
          expect(Number.isFinite(st.probability)).toBe(true);
          expect(st.probability).toBeGreaterThanOrEqual(0);
          expect(st.probability).toBeLessThanOrEqual(1);
          expect(Number.isFinite(st.anomalyScore)).toBe(true);
          expect(st.anomalyScore).toBeGreaterThanOrEqual(0);
          expect(st.anomalyScore).toBeLessThanOrEqual(1);
        }

        for (const entity of result.entityAlerts) {
          expect(Number.isFinite(entity.score)).toBe(true);
          expect(entity.score).toBeGreaterThanOrEqual(0);
          expect(entity.score).toBeLessThanOrEqual(100);
        }
      }),
      { numRuns: 30 }
    );
  });

  it('satisfies Noisy-OR monotonicity when adding any extra weight w > 0', () => {
    fc.assert(
      fc.property(
        fc.array(fc.double({ min: 0.01, max: 0.99, noNaN: true }), { maxLength: 10 }),
        fc.double({ min: 0.01, max: 0.99, noNaN: true }),
        (weights, extra) => {
          const baseProb = computeNoisyOrProbability(weights);
          const withExtra = computeNoisyOrProbability([...weights, extra]);
          expect(withExtra).toBeGreaterThanOrEqual(baseProb - 1e-12);
          expect(withExtra).toBeLessThanOrEqual(1);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('is invariant under row-order permutation when timestamps are distinct', () => {
    fc.assert(
      fc.property(
        fc.array(txRowArb, { minLength: 5, maxLength: 35 }),
        fc.integer({ min: 1, max: 10_000 }),
        (specs, shuffleSeed) => {
          const rows = buildDistinctTimestampRows(specs);
          const shuffled = seededShuffle(createSeededRng(shuffleSeed), rows);

          const r1 = analyzeRawRecords(rows, { config: { seed: 42 } });
          const r2 = analyzeRawRecords(shuffled, { config: { seed: 42 } });

          const txProj = (res: typeof r1) =>
            res.transactions.map((st) => ({
              tx_id: st.tx.tx_id,
              score: st.score,
              riskLevel: st.riskLevel,
              ruleIds: st.hits.map((h) => h.ruleId).sort(),
            }));

          const entProj = (res: typeof r1) =>
            res.entityAlerts.map((e) => ({
              address: e.address,
              score: e.score,
              riskLevel: e.riskLevel,
              triggeredRules: [...e.triggeredRules].sort(),
            }));

          expect(txProj(r1)).toEqual(txProj(r2));
          expect(entProj(r1)).toEqual(entProj(r2));
        }
      ),
      { numRuns: 25 }
    );
  });

  it('satisfies strict causal zero-lookahead prefix invariance for any cutoff timestamp T', () => {
    fc.assert(
      fc.property(
        fc.array(txRowArb, { minLength: 6, maxLength: 40 }),
        fc.double({ min: 0.1, max: 0.9, noNaN: true }),
        (specs, frac) => {
          const rows = buildDistinctTimestampRows(specs);
          const timestamps = rows
            .map((r) => Date.parse(String(r.timestamp)))
            .sort((a, b) => a - b);
          const cutoffIdx = Math.min(
            timestamps.length - 1,
            Math.max(0, Math.floor(timestamps.length * frac))
          );
          const cutoffMs = timestamps[cutoffIdx];

          const prefixRows = rows.filter((r) => Date.parse(String(r.timestamp)) <= cutoffMs);

          const fullRes = analyzeRawRecords(rows, {
            config: { seed: 42, enableIsolationForest: false },
          });
          const prefixRes = analyzeRawRecords(prefixRows, {
            config: { seed: 42, enableIsolationForest: false },
          });

          const fullPrefixSlice = fullRes.transactions
            .filter((st) => st.tx.ts <= cutoffMs)
            .map((st) => ({
              tx_id: st.tx.tx_id,
              score: st.score,
              probability: st.probability,
              riskLevel: st.riskLevel,
              hits: st.hits.map((h) => ({
                ruleId: h.ruleId,
                weight: h.weight,
                deltaScore: h.deltaScore,
              })),
            }));

          const prefixProjected = prefixRes.transactions.map((st) => ({
            tx_id: st.tx.tx_id,
            score: st.score,
            probability: st.probability,
            riskLevel: st.riskLevel,
            hits: st.hits.map((h) => ({
              ruleId: h.ruleId,
              weight: h.weight,
              deltaScore: h.deltaScore,
            })),
          }));

          expect(prefixProjected).toEqual(fullPrefixSlice);
        }
      ),
      { numRuns: 25 }
    );
  });

  it('produces identical scores, alerts, rule hits, and IF anomaly scores across repeated seeded runs', () => {
    const rows = generateDemoLedger({ seed: 42, includeGroundTruthLabels: true, normalCount: 100 });
    const a = analyzeRawRecords(rows, { config: { seed: 42 } });
    const b = analyzeRawRecords(rows, { config: { seed: 42 } });

    expect(a.transactions.map((t) => ({
      id: t.tx.tx_id,
      score: t.score,
      probability: t.probability,
      riskLevel: t.riskLevel,
      anomalyScore: t.anomalyScore,
      rules: t.hits.map((h) => [h.ruleId, h.weight, h.deltaScore]),
    }))).toEqual(b.transactions.map((t) => ({
      id: t.tx.tx_id,
      score: t.score,
      probability: t.probability,
      riskLevel: t.riskLevel,
      anomalyScore: t.anomalyScore,
      rules: t.hits.map((h) => [h.ruleId, h.weight, h.deltaScore]),
    })));

    expect(a.entityAlerts.map((e) => ({
      address: e.address,
      score: e.score,
      riskLevel: e.riskLevel,
      anomalyScore: e.anomalyScore,
      triggeredRules: e.triggeredRules,
    }))).toEqual(b.entityAlerts.map((e) => ({
      address: e.address,
      score: e.score,
      riskLevel: e.riskLevel,
      anomalyScore: e.anomalyScore,
      triggeredRules: e.triggeredRules,
    })));
  });
});
