import type {
  CanonicalTransaction,
  EngineConfig,
  JurisdictionConfig,
  RiskTier,
  RuleDefinition,
  RuleHit,
  RuleId,
  SensitivityProfileId,
} from '../types.ts';
import type { LedgerAdjacencyIndex } from '../contracts.ts';
import { JURISDICTIONS } from '../lists/jurisdictions.ts';
import { getProfileThresholdScale, getProfileWeightMultiplier } from '../schema.ts';

export const HOUR_MS = 3_600_000;
export const DAY_MS = 86_400_000;
export const WINDOW_24H_MS = 24 * HOUR_MS;
export const WINDOW_48H_MS = 48 * HOUR_MS;
export const WINDOW_72H_MS = 72 * HOUR_MS;
export const WINDOW_7D_MS = 7 * DAY_MS;
export const WINDOW_14D_MS = 14 * DAY_MS;
export const WINDOW_90D_MS = 90 * DAY_MS;

export type RawRuleHit = Omit<RuleHit, 'deltaScore'>;

export interface RuleExecutionContext {
  transactions: CanonicalTransaction[];
  adj: LedgerAdjacencyIndex;
  jurisdiction: JurisdictionConfig;
  profile: SensitivityProfileId;
  profileScale: number;
  weightMultiplier: number;
  rulesById: Map<RuleId, RuleDefinition>;
  truncationWarnings: string[];
  addHit(txIdx: number, hit: RawRuleHit): void;
}

export function clampWeight(weight: number): number {
  if (!Number.isFinite(weight)) return 0.01;
  return Math.min(0.99, Math.max(0.01, Number(weight.toFixed(4))));
}

export function formatUsd(amount: number): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  const rounded = Math.round(safe);
  const abs = Math.abs(rounded);
  const formatted = String(abs).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return rounded < 0 ? `-$${formatted}` : `$${formatted}`;
}

export function formatPct(ratio: number): string {
  const safe = Number.isFinite(ratio) ? ratio : 0;
  return `${(safe * 100).toFixed(1)}%`;
}

export function severityRank(tier: RiskTier): number {
  switch (tier) {
    case 'CRITICAL':
      return 4;
    case 'HIGH':
      return 3;
    case 'MEDIUM':
      return 2;
    case 'LOW':
    default:
      return 1;
  }
}

export function dedupeStrings(values: readonly string[], limit = 60): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (!seen.has(v)) {
      seen.add(v);
      out.push(v);
      if (out.length >= limit) break;
    }
  }
  return out;
}

export function dedupeNumbers(values: readonly number[], limit = 60): number[] {
  const seen = new Set<number>();
  const out: number[] = [];
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (!seen.has(v)) {
      seen.add(v);
      out.push(v);
      if (out.length >= limit) break;
    }
  }
  return out;
}

export function buildSupportingRefs(
  transactions: CanonicalTransaction[],
  rawIdxs: readonly number[],
  limit = 60
): { supportingTxIdxs: number[]; supportingTxIds: string[] } {
  const supportingTxIdxs = dedupeNumbers(rawIdxs, limit);
  const supportingTxIds = supportingTxIdxs.map((idx) => transactions[idx]?.tx_id ?? String(idx));
  return { supportingTxIdxs, supportingTxIds };
}

export function getNumericParam(
  rule: RuleDefinition,
  key: string,
  fallback: number
): number {
  const value = rule.params[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

export function makeRuleHit(
  rule: RuleDefinition,
  fields: {
    weight?: number;
    narrative: string;
    supportingTxIdxs: number[];
    supportingTxIds: string[];
    involvedEntities: string[];
    windowStartMs?: number;
    windowEndMs?: number;
    metrics: Record<string, number | string>;
  }
): RawRuleHit {
  return {
    ruleId: rule.id,
    code: rule.code,
    name: rule.name,
    typology: rule.typology,
    severity: rule.severity,
    weight: clampWeight(fields.weight ?? rule.weight),
    regulatorySource: rule.regulatorySource,
    narrative: fields.narrative,
    supportingTxIdxs: fields.supportingTxIdxs,
    supportingTxIds: fields.supportingTxIds,
    involvedEntities: dedupeStrings(fields.involvedEntities, 40),
    windowStartMs: fields.windowStartMs,
    windowEndMs: fields.windowEndMs,
    metrics: fields.metrics,
  };
}

export const DEFAULT_RULES: readonly RuleDefinition[] = [
  {
    id: 'R01_SANCTIONS_LIST',
    code: 'R01',
    name: 'OFAC Sanctions List Match',
    typology: 'Sanctions Evasion',
    severity: 'CRITICAL',
    enabled: true,
    weight: 0.95,
    regulatorySource: 'OFAC SDN List / 31 CFR 501',
    description:
      'Flags any transaction where the sender or recipient matches an exact address in the bundled OFAC SDN sanctions screening snapshot.',
    limitations:
      'Exact address match only; does not cover newly designated addresses added after the bundled list snapshot timestamp.',
    params: {},
  },
  {
    id: 'R02_SANCTIONS_FLAG',
    code: 'R02',
    name: 'Declared Sanctions Exposure',
    typology: 'Sanctions Evasion',
    severity: 'CRITICAL',
    enabled: true,
    weight: 0.9,
    regulatorySource: 'Declared Sanctions Metadata',
    description:
      'Flags transactions explicitly marked as sanctioned via uploaded metadata (`is_sanctioned` or `counterparty_type = sanctioned`).',
    limitations:
      'Relies on upstream provider metadata accuracy; unlabelled sanctioned entities require external screening lists.',
    params: {},
  },
  {
    id: 'R03_MIXER_EXPOSURE',
    code: 'R03',
    name: 'Crypto Mixer / Tumbler Exposure',
    typology: 'Mixing & Obfuscation',
    severity: 'HIGH',
    enabled: true,
    weight: 0.7,
    regulatorySource: 'FATF Virtual Assets Red Flags',
    description:
      'Detects direct interaction with known mixers/tumblers (weight 0.70) and 2-hop indirect receipts from entities that received mixer funds within the prior 72 hours (weight 0.40).',
    limitations:
      'Indirect taint tracking follows a 2-hop causal look-back window and cannot observe off-ledger or privacy-coin breaks.',
    params: {
      indirectWeight: 0.4,
      indirectWindowHours: 72,
    },
  },
  {
    id: 'R04_STRUCT_CASH_AGG',
    code: 'R04',
    name: 'Cash Structuring (24h Aggregation)',
    typology: 'Structuring',
    severity: 'HIGH',
    enabled: true,
    weight: 0.75,
    regulatorySource: '31 CFR 1010.314 / FinCEN',
    description:
      'Identifies 2 or more sub-CTR cash transactions by the same sender (or into the same receiver) within a rolling 24-hour look-back whose aggregate meets or exceeds the statutory CTR threshold.',
    limitations:
      'Applies only to transactions tagged with channel `cash`; misclassified cash deposits are not aggregated.',
    params: {
      windowHours: 24,
      minTxCount: 2,
      ctrThresholdUsd: 10000,
    },
  },
  {
    id: 'R05_STRUCT_NEAR_THRESHOLD',
    code: 'R05',
    name: 'Near-Threshold Structuring (7d)',
    typology: 'Structuring',
    severity: 'HIGH',
    enabled: true,
    weight: 0.6,
    regulatorySource: 'FinCEN Structuring Guidance',
    description:
      'Flags 3 or more outbound transactions by the same sender within a rolling 7-day look-back falling just below the CTR reporting threshold ([85%, 100%) of CTR).',
    limitations:
      'Legitimate recurring payments sized just below $10,000 (e.g., vendor retainers or leases) may trigger alerts.',
    params: {
      windowDays: 7,
      minTxCount: 3,
      lowerRatio: 0.85,
      ctrThresholdUsd: 10000,
    },
  },
  {
    id: 'R06_STRUCT_MULTI_DAY',
    code: 'R06',
    name: 'Multi-Day Sub-CTR Structuring (14d)',
    typology: 'Structuring',
    severity: 'MEDIUM',
    enabled: true,
    weight: 0.55,
    regulatorySource: 'FinCEN Structuring Ruling',
    description:
      'Detects senders with sub-CTR cash or transfer volume in [50%, 100%) of CTR on at least 4 distinct UTC calendar days within 14 days, summing to at least 2x CTR.',
    limitations:
      'Uses UTC day boundaries; businesses operating across time zones or depositing daily cash takings may generate false positives.',
    params: {
      windowDays: 14,
      minDistinctDays: 4,
      dailyLowerRatio: 0.5,
      cumulativeCtrMultiplier: 2,
      ctrThresholdUsd: 10000,
    },
  },
  {
    id: 'R07_PASS_THROUGH',
    code: 'R07',
    name: 'Rapid Pass-Through (Mule Flow)',
    typology: 'Pass-Through / Mule',
    severity: 'HIGH',
    enabled: true,
    weight: 0.65,
    regulatorySource: 'FATF Money Mule / Layering Indicators',
    description:
      'Uses a causal 48-hour FIFO inflow lot queue per entity to flag rapid pass-through where >= 80% of >= $5,000 in matched recent inflows is forwarded out.',
    limitations:
      'Payment processors, clearing desks, and treasury sweep accounts naturally exhibit high pass-through ratios.',
    params: {
      windowHours: 48,
      minMatchedInUsd: 5000,
      minOutRatio: 0.8,
    },
  },
  {
    id: 'R08_FAN_OUT',
    code: 'R08',
    name: 'Fan-Out Disbursement',
    typology: 'Fan-Out / Smurfing',
    severity: 'MEDIUM',
    enabled: true,
    weight: 0.4,
    regulatorySource: 'FATF Placement & Layering',
    description:
      'Flags a non-synthetic sender distributing funds to at least 5 distinct non-synthetic receivers within a rolling 24-hour window totaling >= $10,000.',
    limitations:
      'Payroll engines, airdrop contracts, and legitimate merchant payout wallets produce benign fan-out spikes.',
    params: {
      windowHours: 24,
      minDistinctReceivers: 5,
      minWindowUsd: 10000,
    },
  },
  {
    id: 'R09_FAN_IN',
    code: 'R09',
    name: 'Fan-In Consolidation',
    typology: 'Fan-In / Consolidation',
    severity: 'MEDIUM',
    enabled: true,
    weight: 0.4,
    regulatorySource: 'FATF Integration & Consolidation',
    description:
      'Flags a non-synthetic receiver collecting funds from at least 5 distinct non-synthetic senders within a rolling 24-hour window totaling >= $10,000.',
    limitations:
      'Exchange omnibus deposit addresses, merchants, and fundraising campaigns commonly trigger fan-in rules.',
    params: {
      windowHours: 24,
      minDistinctSenders: 5,
      minWindowUsd: 10000,
    },
  },
  {
    id: 'R10_VELOCITY_SPIKE',
    code: 'R10',
    name: 'Transaction Velocity Spike',
    typology: 'Velocity Anomaly',
    severity: 'MEDIUM',
    enabled: true,
    weight: 0.3,
    regulatorySource: 'Behavioural Monitoring Standard',
    description:
      'Flags a sender whose rolling 24-hour outbound count exceeds max(6, medianPriorDailyCount + 4 * MAD) over >= 7 days of prior history (or >= 10 txs with shorter history).',
    limitations:
      'Seasonal spikes, batch settlements, or automated API workflows can deviate sharply from historical medians.',
    params: {
      windowHours: 24,
      minPriorDays: 7,
      minCount: 6,
      madMultiplier: 4,
      shortHistoryMinCount: 10,
    },
  },
  {
    id: 'R11_DORMANT_BURST',
    code: 'R11',
    name: 'Dormant Account Reactivation Burst',
    typology: 'Dormancy Reactivation',
    severity: 'MEDIUM',
    enabled: true,
    weight: 0.35,
    regulatorySource: 'FATF Account Takeover / Dormancy',
    description:
      'Flags entities with prior activity that remain completely inactive for >= 90 days immediately before a 7-day burst totaling >= $25,000.',
    limitations:
      'Requires historical data spanning >= 90 days; truncated exports may miss dormancy or misread reactivation timing.',
    params: {
      dormantDays: 90,
      burstWindowDays: 7,
      minBurstUsd: 25000,
    },
  },
  {
    id: 'R12_ROUND_TRIP',
    code: 'R12',
    name: 'Directed Round-Trip Cycle',
    typology: 'Circular Flow / Wash',
    severity: 'HIGH',
    enabled: true,
    weight: 0.6,
    regulatorySource: 'FATF Layering / Wash Trading',
    description:
      'Detects causal time-respecting directed cycles of length 2 to 5 completed within 7 days where bottleneck/returned USD is >= 70% of the initial leg and >= $5,000.',
    limitations:
      'Search is strictly bounded per candidate edge (default 250 DFS visits) to protect performance on dense hub graphs.',
    params: {
      windowDays: 7,
      minCycleLen: 2,
      maxCycleLen: 5,
      minReturnRatio: 0.7,
      minCycleUsd: 5000,
      maxVisitsPerEdge: 250,
    },
  },
  {
    id: 'R13_CHAIN_HOP',
    code: 'R13',
    name: 'Cross-Chain Bridge Hop',
    typology: 'Chain Hopping',
    severity: 'MEDIUM',
    enabled: true,
    weight: 0.45,
    regulatorySource: 'FATF Virtual Assets Red Flags',
    description:
      'Flags entities that receive >= $15,000 via a bridge channel or known bridge contract and bridge or swap >= 75% out again within 24 hours.',
    limitations:
      'Arbitrageurs and multi-chain DeFi liquidity managers frequently bridge and swap rapidly for benign yield optimization.',
    params: {
      windowHours: 24,
      minBridgeInUsd: 15000,
      minForwardRatio: 0.75,
    },
  },
  {
    id: 'R14_PEEL_CHAIN',
    code: 'R14',
    name: 'Crypto Peel Chain',
    typology: 'Peel Chain',
    severity: 'HIGH',
    enabled: true,
    weight: 0.5,
    regulatorySource: 'Blockchain Forensics Methodology',
    description:
      'Identifies causal backward chains of >= 4 consecutive hops within 72 hours where each hop receives >= $10,000 and forwards 85%–99% within 24 hours (peeling 1%–15%).',
    limitations:
      'Account-based ledgers lacking UTXO change metadata may approximate fee/peel splits implicitly by forward ratio.',
    params: {
      windowHours: 72,
      hopMaxHours: 24,
      minHops: 4,
      minAmountUsd: 10000,
      minForwardRatio: 0.85,
      maxForwardRatio: 0.99,
    },
  },
  {
    id: 'R15_NEW_WALLET_LARGE',
    code: 'R15',
    name: 'New Wallet Large Rapid Exit',
    typology: 'New Wallet Exit',
    severity: 'MEDIUM',
    enabled: true,
    weight: 0.45,
    regulatorySource: 'FATF Virtual Assets Red Flags',
    description:
      'Flags a newly observed entity whose very first transaction is an inbound receipt >= $50,000 followed by outbound transfers totaling >= 80% within 24 hours.',
    limitations:
      'An entity appearing "new" within an uploaded slice may actually be an established wallet with prior off-slice history.',
    params: {
      windowHours: 24,
      minFirstInUsd: 50000,
      minOutRatio: 0.8,
    },
  },
  {
    id: 'R16_HV_WIRE_UNVERIFIED',
    code: 'R16',
    name: 'High-Value Wire to Unverified Party',
    typology: 'High-Value Fiat',
    severity: 'HIGH',
    enabled: true,
    weight: 0.45,
    regulatorySource: 'BSA / Travel Rule Wire Monitoring',
    description:
      'Flags wire transfers at or above the jurisdiction high-value wire threshold directed to individual or unknown counterparty types.',
    limitations:
      'Real estate closings, private wealth settlements, and legal escrow disbursements frequently involve individual wires.',
    params: {
      minWireUsd: 50000,
    },
  },
  {
    id: 'R17_P2P_HIGH_VALUE',
    code: 'R17',
    name: 'High-Value P2P Transfer',
    typology: 'P2P Abuse',
    severity: 'MEDIUM',
    enabled: true,
    weight: 0.3,
    regulatorySource: 'Consumer Payment App AML Controls',
    description:
      'Flags peer-to-peer or payment-app transfers exceeding the jurisdiction single-transaction limit or 7-day rolling sender P2P limit.',
    limitations:
      'High-value rent payments or family remittances on consumer apps may exceed default thresholds without illicit intent.',
    params: {
      windowDays: 7,
      singleThresholdUsd: 5000,
      window7dThresholdUsd: 10000,
    },
  },
  {
    id: 'R18_ROUND_AMOUNTS',
    code: 'R18',
    name: 'Repeated Round-Amount Transfers',
    typology: 'Structuring',
    severity: 'LOW',
    enabled: true,
    weight: 0.2,
    regulatorySource: 'Behavioural Structuring Indicator',
    description:
      'Flags senders executing >= 3 exact round-thousand outbound transfers (>= $2,000 each, divisible by $1,000) within 7 days totaling >= $20,000.',
    limitations:
      'Loan repayments, fixed retainers, and crypto OTC settlements often use exact round USD amounts.',
    params: {
      windowDays: 7,
      minTxCount: 3,
      minSingleUsd: 2000,
      modulus: 1000,
      minWindowUsd: 20000,
    },
  },
  {
    id: 'R19_HIGH_RISK_JURIS',
    code: 'R19',
    name: 'High-Risk Jurisdiction Exposure',
    typology: 'Jurisdictional Risk',
    severity: 'MEDIUM',
    enabled: true,
    weight: 0.4,
    regulatorySource: 'FATF Grey & Black Lists',
    description:
      'Flags transactions tagged with a country code in the bundled FATF high-risk or increased-monitoring jurisdiction list (>= $1,000 or unpriced).',
    limitations:
      'Jurisdictional risk reflects country-level exposure only and does not verify beneficial ownership or sanctions status.',
    params: {
      minUsd: 1000,
    },
  },
];

export const RULE_MAP: ReadonlyMap<RuleId, RuleDefinition> = new Map(
  DEFAULT_RULES.map((rule) => [rule.id, rule])
);

export function getEffectiveRules(config: EngineConfig): RuleDefinition[] {
  const jurisdiction = JURISDICTIONS[config.jurisdiction] ?? JURISDICTIONS.US_FINCEN;
  const weightMultiplier = getProfileWeightMultiplier(config.profile);
  const thresholdScale = getProfileThresholdScale(config.profile);

  return DEFAULT_RULES.map((baseRule) => {
    const override = config.ruleOverrides?.[baseRule.id];
    const enabled = override?.enabled ?? baseRule.enabled;
    const weight =
      override?.weight !== undefined
        ? clampWeight(override.weight)
        : clampWeight(baseRule.weight * weightMultiplier);

    const params: Record<string, number | string | boolean> = { ...baseRule.params };

    switch (baseRule.id) {
      case 'R03_MIXER_EXPOSURE':
        params.indirectWeight = clampWeight(
          getNumericParam(baseRule, 'indirectWeight', 0.4) * weightMultiplier
        );
        break;
      case 'R04_STRUCT_CASH_AGG':
        params.ctrThresholdUsd = jurisdiction.ctrThresholdUsd;
        break;
      case 'R05_STRUCT_NEAR_THRESHOLD': {
        params.ctrThresholdUsd = jurisdiction.ctrThresholdUsd;
        const scaledRatio =
          config.profile === 'AGGRESSIVE'
            ? 0.8
            : config.profile === 'CONSERVATIVE'
              ? 0.9
              : 0.85;
        params.lowerRatio = scaledRatio;
        break;
      }
      case 'R06_STRUCT_MULTI_DAY':
        params.ctrThresholdUsd = jurisdiction.ctrThresholdUsd;
        break;
      case 'R07_PASS_THROUGH':
        params.minMatchedInUsd = Math.round(5000 * thresholdScale);
        break;
      case 'R08_FAN_OUT':
        params.minDistinctReceivers = Math.max(4, Math.round(5 * thresholdScale));
        params.minWindowUsd = Math.round(10000 * thresholdScale);
        break;
      case 'R09_FAN_IN':
        params.minDistinctSenders = Math.max(4, Math.round(5 * thresholdScale));
        params.minWindowUsd = Math.round(10000 * thresholdScale);
        break;
      case 'R10_VELOCITY_SPIKE':
        params.minCount = Math.max(4, Math.round(6 * thresholdScale));
        params.shortHistoryMinCount = Math.max(6, Math.round(10 * thresholdScale));
        break;
      case 'R11_DORMANT_BURST':
        params.minBurstUsd = Math.round(25000 * thresholdScale);
        break;
      case 'R12_ROUND_TRIP':
        params.minCycleUsd = Math.round(5000 * thresholdScale);
        break;
      case 'R13_CHAIN_HOP':
        params.minBridgeInUsd = Math.round(15000 * thresholdScale);
        break;
      case 'R14_PEEL_CHAIN':
        params.minAmountUsd = Math.round(10000 * thresholdScale);
        break;
      case 'R15_NEW_WALLET_LARGE':
        params.minFirstInUsd = Math.round(50000 * thresholdScale);
        break;
      case 'R16_HV_WIRE_UNVERIFIED':
        params.minWireUsd = Math.round(jurisdiction.highValueWireUsd * thresholdScale);
        break;
      case 'R17_P2P_HIGH_VALUE':
        params.singleThresholdUsd = Math.round(jurisdiction.p2pSingleThresholdUsd * thresholdScale);
        params.window7dThresholdUsd = Math.round(
          jurisdiction.p2pWindow7dThresholdUsd * thresholdScale
        );
        break;
      case 'R18_ROUND_AMOUNTS':
        params.minWindowUsd = Math.round(20000 * thresholdScale);
        break;
      case 'R19_HIGH_RISK_JURIS':
        params.minUsd = Math.round(1000 * thresholdScale);
        break;
      default:
        break;
    }

    if (override?.params) {
      for (const [key, value] of Object.entries(override.params)) {
        params[key] = value;
      }
    }

    return {
      ...baseRule,
      enabled,
      weight,
      params,
    };
  });
}
