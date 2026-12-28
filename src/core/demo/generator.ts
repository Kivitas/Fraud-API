import { createSeededRng, seededInt, seededPick } from '../prng.ts';
import ofacSnapshot from '../lists/ofac-sdn-crypto.json' with { type: 'json' };
import mixersSnapshot from '../lists/mixers.json' with { type: 'json' };
import bridgesSnapshot from '../lists/bridges.json' with { type: 'json' };

const BASE_TIMESTAMP_MS = Date.UTC(2026, 11, 15, 0, 0, 0); // 2026-12-15T00:00:00.000Z
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

interface DemoRowOptions {
  tx_id: string;
  tsMs: number;
  from: string;
  to: string;
  amount: number;
  currency?: string;
  amount_usd?: number;
  channel: string;
  platform: string;
  platform_type: string;
  counterparty_type: string;
  country: string;
  direction?: string;
  is_sanctioned?: boolean;
  is_mixer?: boolean;
  isFraud: 0 | 1;
}

/**
 * Generates a byte-identical, seeded demo ledger covering all major AML
 * typologies (R01, R03, R04, R05, R07, R08, R09, R12, R13, R14, R16, R17, R19)
 * plus realistic everyday institutional, treasury, payroll, and retail traffic.
 *
 * Uses zero `Math.random()` and a fixed UTC anchor timestamp.
 * Omits `is_fraud` by default unless `includeGroundTruthLabels === true`.
 */
export function generateDemoLedger(options?: {
  seed?: number;
  includeGroundTruthLabels?: boolean;
  normalCount?: number;
}): Record<string, unknown>[] {
  const seed = options?.seed ?? 42;
  const includeLabels = options?.includeGroundTruthLabels ?? false;
  const normalCount = options?.normalCount ?? 120;
  const rng = createSeededRng(seed);

  const rawRows: DemoRowOptions[] = [];
  let seq = 1;
  const nextId = (prefix: string) => `${prefix}-${String(seq++).padStart(4, '0')}`;

  // Pull real addresses from bundled snapshots
  const ofacEthAddr =
    ofacSnapshot.entries.find((e) => e.chain === 'ETH')?.address ??
    '0x098b716b8aaf21512996dc57eb0615e2383e2f96';
  const tornadoAddr =
    mixersSnapshot.entries.find((e) => e.matchType === 'exact')?.addressOrPattern ??
    '0xa160cdab225685da1d56aa342ad8841c3b53f291';
  const bridgeStargateAddr =
    bridgesSnapshot.entries.find(
      (e) => e.matchType === 'exact' && e.name.toLowerCase().includes('stargate')
    )?.addressOrPattern ?? '0x8731d54e9d02c286767d56ac03e8037c07e01e98';
  const bridgeWormholeAddr =
    bridgesSnapshot.entries.find(
      (e) => e.matchType === 'exact' && e.name.toLowerCase().includes('wormhole')
    )?.addressOrPattern ?? '0x98f3c9e6e3face36baad05fe09d375ef1464288b';

  // ------------------------------------------------------------------
  // 1. Cash Structuring 24h Aggregation (R04)
  // ------------------------------------------------------------------
  rawRows.push(
    {
      tx_id: nextId('TX-STR4'),
      tsMs: BASE_TIMESTAMP_MS - 12 * DAY_MS + 9 * HOUR_MS,
      from: 'ACCT-CASH-STRUCT-01',
      to: 'BANK-BRANCH-NYC-04',
      amount: 6200,
      currency: 'USD',
      channel: 'cash',
      platform: 'RegionalBank Branch',
      platform_type: 'bank',
      counterparty_type: 'institution',
      country: 'US',
      direction: 'out',
      isFraud: 1,
    },
    {
      tx_id: nextId('TX-STR4'),
      tsMs: BASE_TIMESTAMP_MS - 12 * DAY_MS + 14 * HOUR_MS,
      from: 'ACCT-CASH-STRUCT-01',
      to: 'BANK-BRANCH-NYC-07',
      amount: 5400,
      currency: 'USD',
      channel: 'cash',
      platform: 'RegionalBank Branch',
      platform_type: 'bank',
      counterparty_type: 'institution',
      country: 'US',
      direction: 'out',
      isFraud: 1,
    }
  );

  // ------------------------------------------------------------------
  // 2. Near-Threshold 7d Structuring (R05)
  // ------------------------------------------------------------------
  const r05Amounts = [9450, 9200, 9750];
  for (let i = 0; i < r05Amounts.length; i++) {
    rawRows.push({
      tx_id: nextId('TX-STR5'),
      tsMs: BASE_TIMESTAMP_MS - (11 - i * 2) * DAY_MS + 11 * HOUR_MS,
      from: 'ACCT-NEAR-CTR-02',
      to: `VENDOR-SHELL-0${i + 1}`,
      amount: r05Amounts[i],
      currency: 'USD',
      channel: 'ach',
      platform: 'Metro Commercial Bank',
      platform_type: 'bank',
      counterparty_type: 'merchant',
      country: 'US',
      direction: 'out',
      isFraud: 1,
    });
  }

  // ------------------------------------------------------------------
  // 3. Rapid FIFO Mule Pass-Through + Fan-Out (R07, R08)
  // ------------------------------------------------------------------
  const muleAddr = '0xmule772200000000000000000000000000000101';
  const muleBaseTs = BASE_TIMESTAMP_MS - 9 * DAY_MS + 8 * HOUR_MS;
  rawRows.push({
    tx_id: nextId('TX-MULE'),
    tsMs: muleBaseTs,
    from: '0xfeed110000000000000000000000000000000909',
    to: muleAddr,
    amount: 55000,
    currency: 'USD',
    channel: 'transfer',
    platform: 'Ethereum Mainnet',
    platform_type: 'blockchain',
    counterparty_type: 'exchange',
    country: 'US',
    direction: 'in',
    isFraud: 1,
  });
  const mulePayouts = [8800, 8900, 8700, 8600, 8950, 8550]; // $52,500 = 95.5% of $55,000
  for (let i = 0; i < mulePayouts.length; i++) {
    rawRows.push({
      tx_id: nextId('TX-FOUT'),
      tsMs: muleBaseTs + (i + 1) * 45 * 60_000,
      from: muleAddr,
      to: `0xdrop00000000000000000000000000000000020${i + 1}`,
      amount: mulePayouts[i],
      currency: 'USD',
      channel: 'transfer',
      platform: 'Ethereum Mainnet',
      platform_type: 'blockchain',
      counterparty_type: 'individual',
      country: 'GB',
      direction: 'out',
      isFraud: 1,
    });
  }

  // ------------------------------------------------------------------
  // 4. Fan-In Consolidation (R09)
  // ------------------------------------------------------------------
  const collectorAddr = '0xco11ec7000000000000000000000000000000301';
  const fanInBaseTs = BASE_TIMESTAMP_MS - 8 * DAY_MS + 10 * HOUR_MS;
  const fanInAmounts = [3200, 3850, 3400, 4100, 3600, 3350];
  for (let i = 0; i < fanInAmounts.length; i++) {
    rawRows.push({
      tx_id: nextId('TX-FIN'),
      tsMs: fanInBaseTs + i * 50 * 60_000,
      from: `0xsmrf00000000000000000000000000000000040${i + 1}`,
      to: collectorAddr,
      amount: fanInAmounts[i],
      currency: 'USD',
      channel: 'transfer',
      platform: 'Polygon POS',
      platform_type: 'blockchain',
      counterparty_type: 'individual',
      country: 'US',
      direction: 'in',
      isFraud: 1,
    });
  }

  // ------------------------------------------------------------------
  // 5. OFAC SDN Sanctions List Match (R01)
  // ------------------------------------------------------------------
  rawRows.push({
    tx_id: nextId('TX-OFAC'),
    tsMs: BASE_TIMESTAMP_MS - 7 * DAY_MS + 16 * HOUR_MS,
    from: ofacEthAddr,
    to: '0xdesk550000000000000000000000000000000501',
    amount: 145000,
    currency: 'USD',
    channel: 'transfer',
    platform: 'Ethereum Mainnet',
    platform_type: 'blockchain',
    counterparty_type: 'exchange',
    country: 'US',
    direction: 'in',
    isFraud: 1,
  });

  // ------------------------------------------------------------------
  // 6. Tornado Cash Mixer (direct + 2-hop indirect R03) & Bridge Chain-Hop (R13)
  // ------------------------------------------------------------------
  const mixHop1 = '0xmixh000000000000000000000000000000000601';
  const mixHop2 = '0xchop000000000000000000000000000000000602';
  const mixBaseTs = BASE_TIMESTAMP_MS - 6 * DAY_MS + 7 * HOUR_MS;
  rawRows.push(
    {
      tx_id: nextId('TX-MIX'),
      tsMs: mixBaseTs,
      from: tornadoAddr,
      to: mixHop1,
      amount: 42000,
      currency: 'USD',
      channel: 'mixer',
      platform: 'Tornado Cash',
      platform_type: 'defi',
      counterparty_type: 'mixer',
      country: 'US',
      direction: 'in',
      is_mixer: true,
      isFraud: 1,
    },
    {
      tx_id: nextId('TX-MIX2'),
      tsMs: mixBaseTs + 2 * HOUR_MS,
      from: mixHop1,
      to: mixHop2,
      amount: 39800,
      currency: 'USD',
      channel: 'transfer',
      platform: 'Ethereum Mainnet',
      platform_type: 'blockchain',
      counterparty_type: 'unknown',
      country: 'CH',
      direction: 'out',
      isFraud: 1,
    },
    {
      tx_id: nextId('TX-BRG1'),
      tsMs: mixBaseTs + 5 * HOUR_MS,
      from: bridgeStargateAddr,
      to: mixHop2,
      amount: 28000,
      currency: 'USD',
      channel: 'bridge',
      platform: 'LayerZero Stargate',
      platform_type: 'bridge',
      counterparty_type: 'bridge',
      country: 'SG',
      direction: 'in',
      isFraud: 1,
    },
    {
      tx_id: nextId('TX-BRG2'),
      tsMs: mixBaseTs + 9 * HOUR_MS,
      from: mixHop2,
      to: bridgeWormholeAddr,
      amount: 26500,
      currency: 'USD',
      channel: 'bridge',
      platform: 'Wormhole Bridge',
      platform_type: 'bridge',
      counterparty_type: 'bridge',
      country: 'SG',
      direction: 'out',
      isFraud: 1,
    }
  );

  // ------------------------------------------------------------------
  // 7. 3-Node Directed Round-Trip Wash Cycle A -> B -> C -> A (R12)
  // ------------------------------------------------------------------
  const cycA = '0xcyc1a00000000000000000000000000000000701';
  const cycB = '0xcyc1b00000000000000000000000000000000702';
  const cycC = '0xcyc1c00000000000000000000000000000000703';
  const cycBaseTs = BASE_TIMESTAMP_MS - 5 * DAY_MS + 9 * HOUR_MS;
  rawRows.push(
    {
      tx_id: nextId('TX-CYC'),
      tsMs: cycBaseTs,
      from: cycA,
      to: cycB,
      amount: 32000,
      currency: 'USD',
      channel: 'transfer',
      platform: 'Arbitrum One',
      platform_type: 'blockchain',
      counterparty_type: 'unknown',
      country: 'US',
      isFraud: 1,
    },
    {
      tx_id: nextId('TX-CYC'),
      tsMs: cycBaseTs + 8 * HOUR_MS,
      from: cycB,
      to: cycC,
      amount: 30800,
      currency: 'USD',
      channel: 'transfer',
      platform: 'Arbitrum One',
      platform_type: 'blockchain',
      counterparty_type: 'unknown',
      country: 'US',
      isFraud: 1,
    },
    {
      tx_id: nextId('TX-CYC'),
      tsMs: cycBaseTs + 18 * HOUR_MS,
      from: cycC,
      to: cycA,
      amount: 29600,
      currency: 'USD',
      channel: 'transfer',
      platform: 'Arbitrum One',
      platform_type: 'blockchain',
      counterparty_type: 'unknown',
      country: 'US',
      isFraud: 1,
    }
  );

  // ------------------------------------------------------------------
  // 8. 4-Hop Crypto Peel Chain (R14)
  // ------------------------------------------------------------------
  const pNodes = [
    '0xpee1000000000000000000000000000000000800',
    '0xpee1000000000000000000000000000000000801',
    '0xpee1000000000000000000000000000000000802',
    '0xpee1000000000000000000000000000000000803',
    '0xpee1000000000000000000000000000000000804',
  ];
  const peelMain = [100000, 92000, 84500, 77500];
  const peelOff = [7500, 7000, 6500];
  const peelBaseTs = BASE_TIMESTAMP_MS - 4 * DAY_MS + 6 * HOUR_MS;
  for (let h = 0; h < peelMain.length; h++) {
    rawRows.push({
      tx_id: nextId('TX-PEEL'),
      tsMs: peelBaseTs + h * 4 * HOUR_MS,
      from: pNodes[h],
      to: pNodes[h + 1],
      amount: peelMain[h],
      currency: 'USD',
      channel: 'transfer',
      platform: 'Bitcoin Network',
      platform_type: 'blockchain',
      counterparty_type: 'unknown',
      country: 'US',
      isFraud: 1,
    });
    if (h >= 1 && h - 1 < peelOff.length) {
      rawRows.push({
        tx_id: nextId('TX-POFF'),
        tsMs: peelBaseTs + h * 4 * HOUR_MS + 5 * 60_000,
        from: pNodes[h],
        to: `0xpoff00000000000000000000000000000000089${h}`,
        amount: peelOff[h - 1],
        currency: 'USD',
        channel: 'transfer',
        platform: 'Bitcoin Network',
        platform_type: 'blockchain',
        counterparty_type: 'exchange',
        country: 'DE',
        isFraud: 1,
      });
    }
  }

  // ------------------------------------------------------------------
  // 9. Unverified $85k Wire (R16) & High-Value P2P (R17)
  // ------------------------------------------------------------------
  rawRows.push(
    {
      tx_id: nextId('TX-WIRE'),
      tsMs: BASE_TIMESTAMP_MS - 3 * DAY_MS + 13 * HOUR_MS,
      from: 'ACCT-PRIVATE-CLIENT-99',
      to: 'INDIV-OFFSHORE-908',
      amount: 85000,
      currency: 'USD',
      channel: 'wire',
      platform: 'Fedwire',
      platform_type: 'bank',
      counterparty_type: 'individual',
      country: 'US',
      direction: 'out',
      isFraud: 1,
    },
    {
      tx_id: nextId('TX-P2P'),
      tsMs: BASE_TIMESTAMP_MS - 2 * DAY_MS + 15 * HOUR_MS,
      from: 'USER-PAYAPP-4401',
      to: 'USER-PAYAPP-8812',
      amount: 7200,
      currency: 'USD',
      channel: 'p2p',
      platform: 'InstantPay App',
      platform_type: 'payment_app',
      counterparty_type: 'individual',
      country: 'US',
      direction: 'out',
      isFraud: 1,
    }
  );

  // ------------------------------------------------------------------
  // 10. High-Risk Jurisdiction Exposure (R19)
  // ------------------------------------------------------------------
  rawRows.push(
    {
      tx_id: nextId('TX-HRJ'),
      tsMs: BASE_TIMESTAMP_MS - 2 * DAY_MS + 19 * HOUR_MS,
      from: 'ACCT-TRADE-FIN-14',
      to: 'CORP-MIDDLE-EAST-77',
      amount: 24500,
      currency: 'USD',
      channel: 'wire',
      platform: 'SWIFT',
      platform_type: 'bank',
      counterparty_type: 'institution',
      country: 'IR',
      direction: 'out',
      isFraud: 1,
    },
    {
      tx_id: nextId('TX-HRJ'),
      tsMs: BASE_TIMESTAMP_MS - 1 * DAY_MS + 10 * HOUR_MS,
      from: '0xrisk990000000000000000000000000000000901',
      to: '0xrisk990000000000000000000000000000000902',
      amount: 12000,
      currency: 'USD',
      channel: 'transfer',
      platform: 'Ethereum Mainnet',
      platform_type: 'blockchain',
      counterparty_type: 'unknown',
      country: 'KP',
      direction: 'out',
      isFraud: 1,
    }
  );

  // Subtle hard-negative / hard-positive samples when labelled benchmark mode is enabled
  if (includeLabels) {
    rawRows.push(
      {
        tx_id: nextId('TX-HARD'),
        tsMs: BASE_TIMESTAMP_MS - 1 * DAY_MS + 12 * HOUR_MS,
        from: 'ACCT-CORP-TREASURY-01',
        to: 'INDIV-EXEC-BONUS-02',
        amount: 54000,
        currency: 'USD',
        channel: 'wire',
        platform: 'Fedwire',
        platform_type: 'bank',
        counterparty_type: 'individual',
        country: 'US',
        direction: 'out',
        isFraud: 0, // benign executive payout false positive
      },
      {
        tx_id: nextId('TX-HARD'),
        tsMs: BASE_TIMESTAMP_MS - 1 * DAY_MS + 15 * HOUR_MS,
        from: 'ACCT-LOW-PREP-101',
        to: 'ACCT-LOW-PREP-102',
        amount: 1850,
        currency: 'USD',
        channel: 'ach',
        platform: 'Metro Commercial Bank',
        platform_type: 'bank',
        counterparty_type: 'individual',
        country: 'US',
        direction: 'out',
        isFraud: 1, // subtle illicit prep below rule thresholds
      }
    );
  }

  // ------------------------------------------------------------------
  // Normal Everyday Institutional, Payroll, Treasury & Retail Traffic
  // ------------------------------------------------------------------
  const institutionalSenders = [
    'ACCT-TREASURY-ACME',
    'ACCT-PAYROLL-GLOBAL',
    'ACCT-CORP-NORTHSTAR',
    'ACCT-OPS-HORIZON',
    'ACCT-AP-MERIDIAN',
  ];
  const retailAccounts = Array.from(
    { length: 28 },
    (_, i) => `ACCT-RETAIL-${String(i + 1).padStart(3, '0')}`
  );
  const merchants = [
    'MERCH-CLOUD-HOSTING',
    'MERCH-OFFICE-SUPPLY',
    'MERCH-ENERGY-GRID',
    'MERCH-LOGISTICS-CO',
    'MERCH-SAAS-SUITE',
    'MERCH-GROCERY-MART',
    'MERCH-AIRLINE-GRP',
    'MERCH-INSURANCE-INC',
  ];
  const safeCountries = ['US', 'GB', 'DE', 'FR', 'CA', 'NL', 'AU', 'SG', 'CH', 'JP'];
  const normalChannels = ['ach', 'card', 'transfer', 'wire', 'p2p', 'cash'] as const;

  for (let i = 0; i < normalCount; i++) {
    const channel = seededPick(rng, normalChannels);
    const country = seededPick(rng, safeCountries);
    const dayOffset = seededInt(rng, 0, 29);
    const minOffset = seededInt(rng, 0, 1439);
    const tsMs = BASE_TIMESTAMP_MS - dayOffset * DAY_MS - minOffset * 60_000;

    let from: string;
    let to: string;
    let amount: number;
    let currency = 'USD';
    let platform = 'Metro Commercial Bank';
    let platformType = 'bank';
    let counterpartyType = 'institution';

    if (channel === 'wire') {
      // Institutional B2B wire — avoids R16 because counterparty is institution
      from = seededPick(rng, institutionalSenders);
      to = seededPick(rng, merchants);
      amount = seededInt(rng, 12500, 48000) + seededInt(rng, 1, 99) / 100;
      currency = seededPick(rng, ['USD', 'EUR', 'GBP']);
      platform = 'Fedwire';
      counterpartyType = 'institution';
    } else if (channel === 'p2p') {
      from = seededPick(rng, retailAccounts);
      to = seededPick(rng, retailAccounts);
      if (from === to) to = 'MERCH-GROCERY-MART';
      amount = seededInt(rng, 25, 650) + seededInt(rng, 1, 99) / 100;
      platform = 'RetailPay';
      platformType = 'payment_app';
      counterpartyType = 'individual';
    } else if (channel === 'cash') {
      from = seededPick(rng, retailAccounts);
      to = 'BANK-BRANCH-MAIN';
      amount = seededInt(rng, 120, 850) + seededInt(rng, 1, 99) / 100;
      platform = 'Branch Teller';
      counterpartyType = 'institution';
    } else if (channel === 'card') {
      from = seededPick(rng, retailAccounts);
      to = seededPick(rng, merchants);
      amount = seededInt(rng, 18, 1450) + seededInt(rng, 1, 99) / 100;
      platform = 'Card Network';
      platformType = 'card';
      counterpartyType = 'merchant';
    } else if (channel === 'ach') {
      from = seededPick(rng, institutionalSenders);
      to = seededPick(rng, retailAccounts);
      amount = seededInt(rng, 1100, 4200) + seededInt(rng, 1, 99) / 100;
      platform = 'NACHA ACH';
      counterpartyType = 'individual';
    } else {
      from = seededPick(rng, institutionalSenders);
      to = seededPick(rng, merchants);
      amount = seededInt(rng, 800, 6200) + seededInt(rng, 1, 99) / 100;
      platform = 'Internal Ledger';
      platformType = 'bank';
      counterpartyType = 'merchant';
    }

    // Keep amount non-round to avoid accidental R18 triggers in normal traffic
    amount = Math.round(amount * 100) / 100;
    if (amount % 1000 === 0) amount += 17.43;

    rawRows.push({
      tx_id: nextId('TX-NORM'),
      tsMs,
      from,
      to,
      amount,
      currency,
      channel,
      platform,
      platform_type: platformType,
      counterparty_type: counterpartyType,
      country,
      direction: 'out',
      isFraud: 0,
    });
  }

  // Sort deterministically by timestamp ascending so demo export looks realistic
  rawRows.sort((a, b) => a.tsMs - b.tsMs || a.tx_id.localeCompare(b.tx_id));

  return rawRows.map((row) => {
    const record: Record<string, unknown> = {
      tx_id: row.tx_id,
      timestamp: new Date(row.tsMs).toISOString(),
      from: row.from,
      to: row.to,
      amount: row.amount,
      currency: row.currency ?? 'USD',
      channel: row.channel,
      platform: row.platform,
      platform_type: row.platform_type,
      counterparty_type: row.counterparty_type,
      country: row.country,
      direction: row.direction ?? 'out',
      is_sanctioned: row.is_sanctioned ? 'true' : 'false',
      is_mixer: row.is_mixer ? 'true' : 'false',
    };
    if (row.amount_usd !== undefined) {
      record.amount_usd = row.amount_usd;
    }
    if (includeLabels) {
      record.is_fraud = row.isFraud;
    }
    return record;
  });
}
