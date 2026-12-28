import { describe, expect, it } from 'vitest';
import { analyzeRawRecords, generateDemoLedger } from '../../src/core/engine.ts';
import { createSeededRng, seededInt, seededPick } from '../../src/core/prng.ts';

const BASE_MS = Date.UTC(2026, 10, 1, 0, 0, 0);
const DAY_S = 86_400;

function generateRealisticLedger(totalRows: number, seed = 42): Record<string, unknown>[] {
  const typologyRows = generateDemoLedger({
    seed,
    includeGroundTruthLabels: true,
    normalCount: 0,
  });
  const bgCount = Math.max(0, totalRows - typologyRows.length);
  const rng = createSeededRng(seed);
  const addrs = Array.from(
    { length: 12_000 },
    (_, i) => `0x${(i + 0x100000).toString(16).padStart(12, '0')}`
  );
  const channels = ['ach', 'card', 'transfer', 'wire', 'p2p', 'cash'] as const;
  const countries = ['US', 'GB', 'DE', 'FR', 'CA', 'NL', 'AU', 'SG', 'CH', 'JP'] as const;

  const rows: Record<string, unknown>[] = new Array(typologyRows.length + bgCount);
  for (let i = 0; i < typologyRows.length; i++) {
    rows[i] = typologyRows[i];
  }
  for (let i = 0; i < bgCount; i++) {
    const from = seededPick(rng, addrs);
    let to = seededPick(rng, addrs);
    if (to === from) to = addrs[(i + 1) % addrs.length];
    const channel = seededPick(rng, channels);
    rows[typologyRows.length + i] = {
      tx_id: `BG-${i + 1}`,
      timestamp: new Date(BASE_MS + seededInt(rng, 0, 30 * DAY_S) * 1000).toISOString(),
      from,
      to,
      amount: seededInt(rng, 50, 4500) + 0.37,
      currency: 'USD',
      channel,
      platform: 'Test Rail',
      platform_type: 'bank',
      counterparty_type: channel === 'wire' ? 'institution' : 'individual',
      country: seededPick(rng, countries),
      direction: 'out',
      is_sanctioned: 'false',
      is_mixer: 'false',
      is_fraud: 0,
    };
  }
  return rows;
}

describe('Performance scale verification', () => {
  it('analyzes a deterministic 100,000-row ledger end-to-end with high throughput', () => {
    const rows = generateRealisticLedger(100_000, 42);
    expect(rows.length).toBe(100_000);

    // Warm up JIT paths on a tiny slice
    analyzeRawRecords(rows.slice(0, 500), { config: { seed: 42 } });

    const started = performance.now();
    const result = analyzeRawRecords(rows, { config: { seed: 42 } });
    const elapsedMs = performance.now() - started;
    const totalRowsPerSec = Math.round(result.summary.totalTransactions / (elapsedMs / 1000));
    const engineRowsPerSec = Math.round(
      result.summary.totalTransactions / (Math.max(1, result.summary.durationMs) / 1000)
    );

    console.info(
      `[perf] End-to-end analyzeRawRecords: ${result.summary.totalTransactions.toLocaleString()} rows in ${elapsedMs.toFixed(1)} ms (${totalRowsPerSec.toLocaleString()} rows/sec) | Engine core durationMs: ${result.summary.durationMs.toFixed(1)} ms (${engineRowsPerSec.toLocaleString()} rows/sec)`
    );

    expect(result.summary.totalTransactions).toBe(100_000);
    expect(result.entityAlerts.length).toBeGreaterThan(10_000);
    expect(result.evaluation.available).toBe(true);
    // Realistic 100k-row benchmark: ~3.4s–5.0s end-to-end (~20k–29k rows/sec) uninstrumented,
    // ~8.8s under v8 coverage instrumentation. Gate at 15s to catch regressions without CI flakiness.
    expect(elapsedMs).toBeLessThan(15_000);
  }, 30_000);
});
