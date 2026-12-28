import { describe, expect, it } from 'vitest';
import { analyzeRawRecords, getEffectiveRules } from '../../src/core/engine.ts';
import { createEngineConfig } from '../../src/core/schema.ts';
import type { EngineConfig, RuleId } from '../../src/core/types.ts';

const BASE_MS = Date.UTC(2026, 11, 1, 12, 0, 0);
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

interface TxInput {
  tx_id?: string;
  tsMs: number;
  from: string;
  to: string;
  amount: number;
  currency?: string;
  channel?: string;
  platform?: string;
  platform_type?: string;
  counterparty_type?: string;
  country?: string;
  is_sanctioned?: boolean | string;
  is_mixer?: boolean | string;
}

function makeRows(items: TxInput[]): Record<string, unknown>[] {
  return items.map((item, i) => ({
    tx_id: item.tx_id ?? `TX-${String(i + 1).padStart(3, '0')}`,
    timestamp: new Date(item.tsMs).toISOString(),
    from: item.from,
    to: item.to,
    amount: item.amount,
    currency: item.currency ?? 'USD',
    channel: item.channel ?? 'transfer',
    platform: item.platform ?? 'Test Bank',
    platform_type: item.platform_type ?? 'bank',
    counterparty_type: item.counterparty_type ?? 'institution',
    country: item.country ?? 'US',
    is_sanctioned: item.is_sanctioned ?? 'false',
    is_mixer: item.is_mixer ?? 'false',
  }));
}

function runScenario(items: TxInput[], config?: Partial<EngineConfig>) {
  return analyzeRawRecords(makeRows(items), {
    config: { enableIsolationForest: false, ...config },
  });
}

function hasRule(result: ReturnType<typeof runScenario>, ruleId: RuleId, txId?: string): boolean {
  return result.transactions.some(
    (st) => (!txId || st.tx.tx_id === txId) && st.hits.some((h) => h.ruleId === ruleId)
  );
}

describe('Golden AML rule tests (R01–R19)', () => {
  it('R01_SANCTIONS_LIST matches exact OFAC addresses case-insensitively for EVM and ignores delisted Tornado Cash', () => {
    const pos = runScenario([
      {
        tx_id: 'OFAC-ETH',
        tsMs: BASE_MS,
        from: '0x098B716B8AAF21512996DC57EB0615E2383E2F96',
        to: '0xcleanreceiver000000000000000000000000001',
        amount: 500,
      },
      {
        tx_id: 'OFAC-BTC',
        tsMs: BASE_MS + HOUR_MS,
        from: '3Lpoy53K625zVeE47ZasiG5jGkAxJ27kh1',
        to: '1CleanWalletAddress',
        amount: 1000,
      },
    ]);
    expect(hasRule(pos, 'R01_SANCTIONS_LIST', 'OFAC-ETH')).toBe(true);
    expect(hasRule(pos, 'R01_SANCTIONS_LIST', 'OFAC-BTC')).toBe(true);
    expect(pos.transactions[0].riskLevel).toBe('CRITICAL');

    const neg = runScenario([
      {
        tx_id: 'TORNADO-DELISTED',
        tsMs: BASE_MS,
        from: '0xa160cdab225685da1d56aa342ad8841c3b53f291',
        to: '0xcleanreceiver000000000000000000000000001',
        amount: 500,
      },
    ]);
    expect(hasRule(neg, 'R01_SANCTIONS_LIST')).toBe(false);
    expect(hasRule(neg, 'R03_MIXER_EXPOSURE')).toBe(true);
  });

  it('R02_SANCTIONS_FLAG triggers on declared is_sanctioned or counterparty_type=sanctioned only', () => {
    const pos = runScenario([
      { tx_id: 'DECL-1', tsMs: BASE_MS, from: 'A', to: 'B', amount: 250, is_sanctioned: 'true' },
      { tx_id: 'DECL-2', tsMs: BASE_MS + HOUR_MS, from: 'C', to: 'D', amount: 250, counterparty_type: 'sanctioned' },
    ]);
    expect(hasRule(pos, 'R02_SANCTIONS_FLAG', 'DECL-1')).toBe(true);
    expect(hasRule(pos, 'R02_SANCTIONS_FLAG', 'DECL-2')).toBe(true);

    const neg = runScenario([
      { tx_id: 'CLEAN', tsMs: BASE_MS, from: 'A', to: 'B', amount: 250, is_sanctioned: 'false', counterparty_type: 'institution' },
    ]);
    expect(hasRule(neg, 'R02_SANCTIONS_FLAG')).toBe(false);
  });

  it('R03_MIXER_EXPOSURE detects direct mixer (0.70) and 2-hop indirect within 72h (0.40) but not after 72h', () => {
    const res = runScenario([
      {
        tx_id: 'MIX-DIRECT',
        tsMs: BASE_MS,
        from: '0xa160cdab225685da1d56aa342ad8841c3b53f291',
        to: '0xmid0000000000000000000000000000000000001',
        amount: 20000,
      },
      {
        tx_id: 'MIX-INDIRECT-IN',
        tsMs: BASE_MS + 10 * HOUR_MS,
        from: '0xmid0000000000000000000000000000000000001',
        to: '0xdest000000000000000000000000000000000002',
        amount: 18000,
      },
      {
        tx_id: 'MIX-INDIRECT-LATE',
        tsMs: BASE_MS + 73 * HOUR_MS,
        from: '0xmid0000000000000000000000000000000000001',
        to: '0xdest000000000000000000000000000000000003',
        amount: 1000,
      },
    ]);
    const directHit = res.transactions.find((s) => s.tx.tx_id === 'MIX-DIRECT')!.hits.find((h) => h.ruleId === 'R03_MIXER_EXPOSURE');
    const indirectHit = res.transactions.find((s) => s.tx.tx_id === 'MIX-INDIRECT-IN')!.hits.find((h) => h.ruleId === 'R03_MIXER_EXPOSURE');
    expect(directHit?.weight).toBe(0.7);
    expect(indirectHit?.weight).toBe(0.4);
    expect(hasRule(res, 'R03_MIXER_EXPOSURE', 'MIX-INDIRECT-LATE')).toBe(false);
  });

  it('R04_STRUCT_CASH_AGG enforces 24h window, $9,999 vs $10,000 CTR, and US_FINCEN vs EU_AMLD thresholds', () => {
    const under = runScenario([
      { tsMs: BASE_MS, from: 'S1', to: 'B1', amount: 4999, channel: 'cash' },
      { tsMs: BASE_MS + 2 * HOUR_MS, from: 'S1', to: 'B2', amount: 5000, channel: 'cash' },
    ]);
    expect(hasRule(under, 'R04_STRUCT_CASH_AGG')).toBe(false);

    const exact = runScenario([
      { tsMs: BASE_MS, from: 'S1', to: 'B1', amount: 5000, channel: 'cash' },
      { tsMs: BASE_MS + 2 * HOUR_MS, from: 'S1', to: 'B2', amount: 5000, channel: 'cash' },
    ]);
    expect(hasRule(exact, 'R04_STRUCT_CASH_AGG')).toBe(true);

    const euBoundary = [
      { tsMs: BASE_MS, from: 'S2', to: 'B1', amount: 5200, channel: 'cash' },
      { tsMs: BASE_MS + 2 * HOUR_MS, from: 'S2', to: 'B2', amount: 5200, channel: 'cash' },
    ];
    expect(hasRule(runScenario(euBoundary, { jurisdiction: 'US_FINCEN' }), 'R04_STRUCT_CASH_AGG')).toBe(true);
    expect(hasRule(runScenario(euBoundary, { jurisdiction: 'EU_AMLD' }), 'R04_STRUCT_CASH_AGG')).toBe(false);

    // Receiver aggregation triggers too
    const receiverAgg = runScenario([
      { tsMs: BASE_MS, from: 'C1', to: 'RCV-HUB', amount: 6000, channel: 'cash' },
      { tsMs: BASE_MS + HOUR_MS, from: 'C2', to: 'RCV-HUB', amount: 5000, channel: 'cash' },
    ]);
    expect(hasRule(receiverAgg, 'R04_STRUCT_CASH_AGG')).toBe(true);

    // Outside 24h window or non-cash channel must NOT trigger
    const outsideWindow = runScenario([
      { tsMs: BASE_MS, from: 'S3', to: 'B1', amount: 6000, channel: 'cash' },
      { tsMs: BASE_MS + 25 * HOUR_MS, from: 'S3', to: 'B2', amount: 6000, channel: 'cash' },
    ]);
    expect(hasRule(outsideWindow, 'R04_STRUCT_CASH_AGG')).toBe(false);
    const achOnly = runScenario([
      { tsMs: BASE_MS, from: 'S4', to: 'B1', amount: 6000, channel: 'ach' },
      { tsMs: BASE_MS + HOUR_MS, from: 'S4', to: 'B2', amount: 6000, channel: 'ach' },
    ]);
    expect(hasRule(achOnly, 'R04_STRUCT_CASH_AGG')).toBe(false);
  });

  it('R05_STRUCT_NEAR_THRESHOLD catches 7d smurfing, ignores monthly $9k salary, and honors sensitivity profiles', () => {
    const pos = runScenario([
      { tsMs: BASE_MS, from: 'SMURF', to: 'V1', amount: 9100, channel: 'ach' },
      { tsMs: BASE_MS + 2 * DAY_MS, from: 'SMURF', to: 'V2', amount: 9200, channel: 'ach' },
      { tsMs: BASE_MS + 4 * DAY_MS, from: 'SMURF', to: 'V3', amount: 9400, channel: 'ach' },
    ]);
    expect(hasRule(pos, 'R05_STRUCT_NEAR_THRESHOLD')).toBe(true);

    // Negative control: year-long monthly $9,000 salary
    const salary = Array.from({ length: 12 }, (_, m) => ({
      tsMs: BASE_MS + m * 30 * DAY_MS,
      from: 'EMP-CORP',
      to: 'WORKER-01',
      amount: 9000,
      channel: 'ach',
    }));
    expect(hasRule(runScenario(salary), 'R05_STRUCT_NEAR_THRESHOLD')).toBe(false);

    // Sensitivity profile boundary: $8,200 is inside [80%, 100%) only for AGGRESSIVE
    const borderline = [
      { tsMs: BASE_MS, from: 'BDR', to: 'V1', amount: 8200, channel: 'ach' },
      { tsMs: BASE_MS + DAY_MS, from: 'BDR', to: 'V2', amount: 8200, channel: 'ach' },
      { tsMs: BASE_MS + 2 * DAY_MS, from: 'BDR', to: 'V3', amount: 8200, channel: 'ach' },
    ];
    expect(hasRule(runScenario(borderline, { profile: 'CONSERVATIVE' }), 'R05_STRUCT_NEAR_THRESHOLD')).toBe(false);
    expect(hasRule(runScenario(borderline, { profile: 'STANDARD' }), 'R05_STRUCT_NEAR_THRESHOLD')).toBe(false);
    expect(hasRule(runScenario(borderline, { profile: 'AGGRESSIVE' }), 'R05_STRUCT_NEAR_THRESHOLD')).toBe(true);

    // $10,000 exact is >= CTR so not near-threshold
    const atCtr = [
      { tsMs: BASE_MS, from: 'CTR', to: 'V1', amount: 10000, channel: 'ach' },
      { tsMs: BASE_MS + DAY_MS, from: 'CTR', to: 'V2', amount: 10000, channel: 'ach' },
      { tsMs: BASE_MS + 2 * DAY_MS, from: 'CTR', to: 'V3', amount: 10000, channel: 'ach' },
    ];
    expect(hasRule(runScenario(atCtr), 'R05_STRUCT_NEAR_THRESHOLD')).toBe(false);
  });

  it('R06_STRUCT_MULTI_DAY detects 4 distinct UTC days in 14d summing >= 2x CTR, rejects same-day or monthly cadence', () => {
    const pos = [0, 2, 5, 9].map((d) => ({
      tsMs: BASE_MS + d * DAY_MS,
      from: 'MD-SENDER',
      to: 'BANK-BRANCH',
      amount: 6000,
      channel: 'cash',
    }));
    expect(hasRule(runScenario(pos), 'R06_STRUCT_MULTI_DAY')).toBe(true);

    const sameDay = [0, 1, 2, 3].map((h) => ({
      tsMs: BASE_MS + h * HOUR_MS,
      from: 'SD-SENDER',
      to: 'BANK-BRANCH',
      amount: 6000,
      channel: 'cash',
    }));
    expect(hasRule(runScenario(sameDay), 'R06_STRUCT_MULTI_DAY')).toBe(false);

    const monthly = [0, 30, 60, 90].map((d) => ({
      tsMs: BASE_MS + d * DAY_MS,
      from: 'MO-SENDER',
      to: 'BANK-BRANCH',
      amount: 6000,
      channel: 'transfer',
    }));
    expect(hasRule(runScenario(monthly), 'R06_STRUCT_MULTI_DAY')).toBe(false);
  });

  it('R07_PASS_THROUGH flags rapid FIFO >= 80% pass-through >= $5k in 48h and ignores delayed/partial flow', () => {
    const pos = runScenario([
      { tsMs: BASE_MS, from: 'SRC', to: 'MULE', amount: 10000 },
      { tsMs: BASE_MS + 6 * HOUR_MS, from: 'MULE', to: 'DST', amount: 9000 },
    ]);
    expect(hasRule(pos, 'R07_PASS_THROUGH')).toBe(true);

    const late = runScenario([
      { tsMs: BASE_MS, from: 'SRC', to: 'MULE', amount: 10000 },
      { tsMs: BASE_MS + 49 * HOUR_MS, from: 'MULE', to: 'DST', amount: 9000 },
    ]);
    expect(hasRule(late, 'R07_PASS_THROUGH')).toBe(false);

    const lowRatio = runScenario([
      { tsMs: BASE_MS, from: 'SRC', to: 'MULE', amount: 10000 },
      { tsMs: BASE_MS + 2 * HOUR_MS, from: 'MULE', to: 'DST', amount: 5000 },
    ]);
    expect(hasRule(lowRatio, 'R07_PASS_THROUGH')).toBe(false);
  });

  it('R08_FAN_OUT requires >= 5 distinct non-synthetic receivers totaling >= $10k in 24h', () => {
    const pos = [1, 2, 3, 4, 5].map((i) => ({
      tsMs: BASE_MS + i * HOUR_MS,
      from: 'DIST',
      to: `RCV-${i}`,
      amount: 2500,
    }));
    expect(hasRule(runScenario(pos), 'R08_FAN_OUT')).toBe(true);

    const onlyFour = [1, 2, 3, 4, 4].map((i, idx) => ({
      tsMs: BASE_MS + idx * HOUR_MS,
      from: 'DIST',
      to: `RCV-${i}`,
      amount: 3000,
    }));
    expect(hasRule(runScenario(onlyFour), 'R08_FAN_OUT')).toBe(false);

    const anonTargets = [1, 2, 3, 4, 5].map((i) => ({
      tsMs: BASE_MS + i * HOUR_MS,
      from: 'DIST',
      to: 'unknown',
      amount: 3000,
    }));
    expect(hasRule(runScenario(anonTargets), 'R08_FAN_OUT')).toBe(false);
  });

  it('R09_FAN_IN requires >= 5 distinct non-synthetic senders totaling >= $10k in 24h', () => {
    const pos = [1, 2, 3, 4, 5].map((i) => ({
      tsMs: BASE_MS + i * HOUR_MS,
      from: `SND-${i}`,
      to: 'HUB',
      amount: 2200,
    }));
    expect(hasRule(runScenario(pos), 'R09_FAN_IN')).toBe(true);

    // Clean merchant receiving steady payments spaced 10h apart (never 5 within 24h)
    const cleanMerchant = [0, 1, 2, 3, 4, 5, 6].map((i) => ({
      tsMs: BASE_MS + i * 10 * HOUR_MS,
      from: `CUST-${i}`,
      to: 'CLEAN-MERCHANT',
      amount: 2500,
    }));
    expect(hasRule(runScenario(cleanMerchant), 'R09_FAN_IN')).toBe(false);
  });

  it('R10_VELOCITY_SPIKE flags median+4*MAD spikes and short-history bursts while honoring profile scaling', () => {
    // 8 prior days of 1 tx/day (median=1, MAD=0) -> STANDARD threshold=6 (need >6), AGGRESSIVE threshold=5 (need >5)
    const baseline: TxInput[] = Array.from({ length: 8 }, (_, d) => ({
      tsMs: BASE_MS + d * DAY_MS,
      from: 'VEL-USER',
      to: `M-${d}`,
      amount: 100,
    }));
    const burst6: TxInput[] = Array.from({ length: 6 }, (_, i) => ({
      tsMs: BASE_MS + 9 * DAY_MS + i * 10 * 60_000,
      from: 'VEL-USER',
      to: `B-${i}`,
      amount: 100,
    }));
    const burst7: TxInput[] = [
      ...burst6,
      { tsMs: BASE_MS + 9 * DAY_MS + 90 * 60_000, from: 'VEL-USER', to: 'B-6', amount: 100 },
    ];
    expect(hasRule(runScenario([...baseline, ...burst7], { profile: 'STANDARD' }), 'R10_VELOCITY_SPIKE')).toBe(true);
    expect(hasRule(runScenario([...baseline, ...burst6], { profile: 'STANDARD' }), 'R10_VELOCITY_SPIKE')).toBe(false);
    expect(hasRule(runScenario([...baseline, ...burst6], { profile: 'AGGRESSIVE' }), 'R10_VELOCITY_SPIKE')).toBe(true);

    // Short history >= 10 in 24h
    const shortBurst = Array.from({ length: 10 }, (_, i) => ({
      tsMs: BASE_MS + i * 60_000,
      from: 'NEW-FAST',
      to: `T-${i}`,
      amount: 100,
    }));
    expect(hasRule(runScenario(shortBurst), 'R10_VELOCITY_SPIKE')).toBe(true);
  });

  it('R11_DORMANT_BURST detects >= 90d dormancy followed by >= $25k burst in 7d', () => {
    const pos = runScenario([
      { tsMs: BASE_MS, from: 'OLD-ACCT', to: 'MERCH', amount: 200 },
      { tsMs: BASE_MS + 95 * DAY_MS, from: 'SRC', to: 'OLD-ACCT', amount: 15000 },
      { tsMs: BASE_MS + 97 * DAY_MS, from: 'OLD-ACCT', to: 'DST', amount: 15000 },
    ]);
    expect(hasRule(pos, 'R11_DORMANT_BURST')).toBe(true);

    const shortGap = runScenario([
      { tsMs: BASE_MS, from: 'OLD-ACCT', to: 'MERCH', amount: 200 },
      { tsMs: BASE_MS + 60 * DAY_MS, from: 'SRC', to: 'OLD-ACCT', amount: 30000 },
    ]);
    expect(hasRule(shortGap, 'R11_DORMANT_BURST')).toBe(false);

    const smallBurst = runScenario([
      { tsMs: BASE_MS, from: 'OLD-ACCT', to: 'MERCH', amount: 200 },
      { tsMs: BASE_MS + 100 * DAY_MS, from: 'SRC', to: 'OLD-ACCT', amount: 10000 },
    ]);
    expect(hasRule(smallBurst, 'R11_DORMANT_BURST')).toBe(false);
  });

  it('R12_ROUND_TRIP detects 2-hop and 3-hop causal cycles within 7d and rejects expired or low-return loops', () => {
    const cycle3 = runScenario([
      { tx_id: 'C1', tsMs: BASE_MS, from: 'A', to: 'B', amount: 30000 },
      { tx_id: 'C2', tsMs: BASE_MS + 4 * HOUR_MS, from: 'B', to: 'C', amount: 28500 },
      { tx_id: 'C3', tsMs: BASE_MS + 8 * HOUR_MS, from: 'C', to: 'A', amount: 27000 },
    ]);
    expect(hasRule(cycle3, 'R12_ROUND_TRIP', 'C3')).toBe(true);

    const cycle2 = runScenario([
      { tx_id: 'D1', tsMs: BASE_MS, from: 'A', to: 'B', amount: 10000 },
      { tx_id: 'D2', tsMs: BASE_MS + 2 * HOUR_MS, from: 'B', to: 'A', amount: 9500 },
    ]);
    expect(hasRule(cycle2, 'R12_ROUND_TRIP', 'D2')).toBe(true);

    const expired = runScenario([
      { tsMs: BASE_MS, from: 'A', to: 'B', amount: 30000 },
      { tsMs: BASE_MS + 8 * DAY_MS, from: 'B', to: 'A', amount: 29000 },
    ]);
    expect(hasRule(expired, 'R12_ROUND_TRIP')).toBe(false);

    const lowReturn = runScenario([
      { tsMs: BASE_MS, from: 'A', to: 'B', amount: 30000 },
      { tsMs: BASE_MS + 2 * HOUR_MS, from: 'B', to: 'A', amount: 15000 },
    ]);
    expect(hasRule(lowReturn, 'R12_ROUND_TRIP')).toBe(false);
  });

  it('R13_CHAIN_HOP flags bridge-in -> bridge/swap-out >= 75% in 24h and avoids "shop" false positives', () => {
    const pos = runScenario([
      {
        tx_id: 'BR-IN',
        tsMs: BASE_MS,
        from: '0x8731d54e9d02c286767d56ac03e8037c07e01e98',
        to: '0xhopper0000000000000000000000000000000001',
        amount: 20000,
        channel: 'bridge',
        platform: 'Stargate',
      },
      {
        tx_id: 'BR-OUT',
        tsMs: BASE_MS + 5 * HOUR_MS,
        from: '0xhopper0000000000000000000000000000000001',
        to: '0x98f3c9e6e3face36baad05fe09d375ef1464288b',
        amount: 18000,
        channel: 'swap',
        platform: 'DEX',
      },
    ]);
    expect(hasRule(pos, 'R13_CHAIN_HOP', 'BR-OUT')).toBe(true);

    const negLateAndWordBoundary = runScenario([
      { tsMs: BASE_MS, from: 'BANK', to: 'USER', amount: 20000, channel: 'transfer', platform: 'Coffee Shop' },
      { tsMs: BASE_MS + 2 * HOUR_MS, from: 'USER', to: 'DEX', amount: 18000, channel: 'swap', platform: 'DEX' },
    ]);
    expect(hasRule(negLateAndWordBoundary, 'R13_CHAIN_HOP')).toBe(false);

    const negDelayed = runScenario([
      { tsMs: BASE_MS, from: 'BRG', to: 'USER', amount: 20000, channel: 'bridge', platform: 'Wormhole' },
      { tsMs: BASE_MS + 25 * HOUR_MS, from: 'USER', to: 'BRG2', amount: 18000, channel: 'bridge', platform: 'Stargate' },
    ]);
    expect(hasRule(negDelayed, 'R13_CHAIN_HOP')).toBe(false);
  });

  it('R14_PEEL_CHAIN detects 4-hop peel chain within 72h and rejects 3-hop or steep drop chains', () => {
    const pos = runScenario([
      { tx_id: 'P1', tsMs: BASE_MS, from: 'N0', to: 'N1', amount: 100000 },
      { tx_id: 'P2', tsMs: BASE_MS + 3 * HOUR_MS, from: 'N1', to: 'N2', amount: 92000 },
      { tx_id: 'P3', tsMs: BASE_MS + 6 * HOUR_MS, from: 'N2', to: 'N3', amount: 84500 },
      { tx_id: 'P4', tsMs: BASE_MS + 9 * HOUR_MS, from: 'N3', to: 'N4', amount: 77500 },
    ]);
    expect(hasRule(pos, 'R14_PEEL_CHAIN', 'P4')).toBe(true);

    const only3 = runScenario([
      { tsMs: BASE_MS, from: 'N0', to: 'N1', amount: 100000 },
      { tsMs: BASE_MS + 3 * HOUR_MS, from: 'N1', to: 'N2', amount: 92000 },
      { tsMs: BASE_MS + 6 * HOUR_MS, from: 'N2', to: 'N3', amount: 84500 },
    ]);
    expect(hasRule(only3, 'R14_PEEL_CHAIN')).toBe(false);
  });

  it('R15_NEW_WALLET_LARGE flags new wallet receiving >= $50k first and exiting >= 80% within 24h', () => {
    const pos = runScenario([
      { tsMs: BASE_MS, from: 'WHALE', to: 'NEW-W', amount: 60000 },
      { tsMs: BASE_MS + 4 * HOUR_MS, from: 'NEW-W', to: 'EXIT-W', amount: 50000 },
    ]);
    expect(hasRule(pos, 'R15_NEW_WALLET_LARGE')).toBe(true);

    const priorActivity = runScenario([
      { tsMs: BASE_MS - DAY_MS, from: 'EST-W', to: 'MERCH', amount: 50 },
      { tsMs: BASE_MS, from: 'WHALE', to: 'EST-W', amount: 60000 },
      { tsMs: BASE_MS + 4 * HOUR_MS, from: 'EST-W', to: 'EXIT-W', amount: 50000 },
    ]);
    expect(hasRule(priorActivity, 'R15_NEW_WALLET_LARGE')).toBe(false);

    const slowExit = runScenario([
      { tsMs: BASE_MS, from: 'WHALE', to: 'NEW-W2', amount: 60000 },
      { tsMs: BASE_MS + 25 * HOUR_MS, from: 'NEW-W2', to: 'EXIT-W', amount: 50000 },
    ]);
    expect(hasRule(slowExit, 'R15_NEW_WALLET_LARGE')).toBe(false);
  });

  it('R16_HV_WIRE_UNVERIFIED respects jurisdiction thresholds and ignores institutional/merchant wires', () => {
    const usBelow = runScenario([
      { tsMs: BASE_MS, from: 'CORP', to: 'IND', amount: 49999, channel: 'wire', counterparty_type: 'individual' },
    ], { jurisdiction: 'US_FINCEN' });
    expect(hasRule(usBelow, 'R16_HV_WIRE_UNVERIFIED')).toBe(false);

    const at52k: TxInput[] = [
      { tsMs: BASE_MS, from: 'CORP', to: 'IND', amount: 52000, channel: 'wire', counterparty_type: 'unknown' },
    ];
    expect(hasRule(runScenario(at52k, { jurisdiction: 'US_FINCEN' }), 'R16_HV_WIRE_UNVERIFIED')).toBe(true);
    expect(hasRule(runScenario(at52k, { jurisdiction: 'EU_AMLD' }), 'R16_HV_WIRE_UNVERIFIED')).toBe(false);

    const instWire = runScenario([
      { tsMs: BASE_MS, from: 'CORP', to: 'BANK', amount: 150000, channel: 'wire', counterparty_type: 'institution' },
    ]);
    expect(hasRule(instWire, 'R16_HV_WIRE_UNVERIFIED')).toBe(false);
  });

  it('R17_P2P_HIGH_VALUE catches single and 7d rolling P2P limits and respects jurisdiction boundaries', () => {
    const single = [{ tsMs: BASE_MS, from: 'U1', to: 'U2', amount: 5200, channel: 'p2p' }];
    expect(hasRule(runScenario(single, { jurisdiction: 'US_FINCEN' }), 'R17_P2P_HIGH_VALUE')).toBe(true);
    expect(hasRule(runScenario(single, { jurisdiction: 'EU_AMLD' }), 'R17_P2P_HIGH_VALUE')).toBe(false);

    const rolling7d = [0, 1, 2, 3].map((d) => ({
      tsMs: BASE_MS + d * DAY_MS,
      from: 'U3',
      to: `U-${d}`,
      amount: 4000,
      channel: 'p2p',
    }));
    expect(hasRule(runScenario(rolling7d, { jurisdiction: 'US_FINCEN' }), 'R17_P2P_HIGH_VALUE')).toBe(true);

    const spaced = [0, 10, 20, 30].map((d) => ({
      tsMs: BASE_MS + d * DAY_MS,
      from: 'U4',
      to: `U-${d}`,
      amount: 4000,
      channel: 'p2p',
    }));
    expect(hasRule(runScenario(spaced, { jurisdiction: 'US_FINCEN' }), 'R17_P2P_HIGH_VALUE')).toBe(false);
  });

  it('R18_ROUND_AMOUNTS flags >= 3 exact $1k multiples totaling >= $20k in 7d and ignores non-round or sparse amounts', () => {
    const pos = [0, 1, 2].map((d) => ({
      tsMs: BASE_MS + d * DAY_MS,
      from: 'RND',
      to: `T-${d}`,
      amount: 10000,
    }));
    expect(hasRule(runScenario(pos), 'R18_ROUND_AMOUNTS')).toBe(true);

    const nonRound = [0, 1, 2].map((d) => ({
      tsMs: BASE_MS + d * DAY_MS,
      from: 'RND',
      to: `T-${d}`,
      amount: 10017.43,
    }));
    expect(hasRule(runScenario(nonRound), 'R18_ROUND_AMOUNTS')).toBe(false);

    const tooSmallTotal = [0, 1, 2].map((d) => ({
      tsMs: BASE_MS + d * DAY_MS,
      from: 'RND',
      to: `T-${d}`,
      amount: 5000,
    }));
    expect(hasRule(runScenario(tooSmallTotal), 'R18_ROUND_AMOUNTS')).toBe(false);
  });

  it('R19_HIGH_RISK_JURIS flags FATF high-risk country codes/names >= minUsd or unpriced and ignores safe countries', () => {
    const pos = runScenario([
      { tx_id: 'HRJ-IR', tsMs: BASE_MS, from: 'A', to: 'B', amount: 1500, country: 'IR' },
      { tx_id: 'HRJ-NAME', tsMs: BASE_MS + HOUR_MS, from: 'A', to: 'B', amount: 1500, country: 'iran' },
      { tx_id: 'HRJ-UNPRICED', tsMs: BASE_MS + 2 * HOUR_MS, from: 'A', to: 'B', amount: 50, currency: 'EXOTIC', country: 'KP' },
      { tx_id: 'SAFE-DE', tsMs: BASE_MS + 3 * HOUR_MS, from: 'A', to: 'B', amount: 50000, country: 'DE' },
    ]);
    expect(hasRule(pos, 'R19_HIGH_RISK_JURIS', 'HRJ-IR')).toBe(true);
    expect(hasRule(pos, 'R19_HIGH_RISK_JURIS', 'HRJ-NAME')).toBe(true);
    expect(hasRule(pos, 'R19_HIGH_RISK_JURIS', 'HRJ-UNPRICED')).toBe(true);
    expect(hasRule(pos, 'R19_HIGH_RISK_JURIS', 'SAFE-DE')).toBe(false);

    const belowStd: TxInput[] = [{ tsMs: BASE_MS, from: 'A', to: 'B', amount: 900, country: 'IR' }];
    expect(hasRule(runScenario(belowStd, { profile: 'STANDARD' }), 'R19_HIGH_RISK_JURIS')).toBe(false);
    expect(hasRule(runScenario(belowStd, { profile: 'AGGRESSIVE' }), 'R19_HIGH_RISK_JURIS')).toBe(true);
  });

  it('scales effective rule weights monotonically across CONSERVATIVE < STANDARD < AGGRESSIVE', () => {
    const conservative = getEffectiveRules(createEngineConfig({ profile: 'CONSERVATIVE' }));
    const standard = getEffectiveRules(createEngineConfig({ profile: 'STANDARD' }));
    const aggressive = getEffectiveRules(createEngineConfig({ profile: 'AGGRESSIVE' }));

    expect(conservative).toHaveLength(19);
    const r04C = conservative.find((r) => r.id === 'R04_STRUCT_CASH_AGG')!;
    const r04S = standard.find((r) => r.id === 'R04_STRUCT_CASH_AGG')!;
    const r04A = aggressive.find((r) => r.id === 'R04_STRUCT_CASH_AGG')!;
    expect(r04C.weight).toBeLessThan(r04S.weight);
    expect(r04S.weight).toBeLessThan(r04A.weight);
  });
});
