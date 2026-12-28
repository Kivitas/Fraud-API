export type RiskTier = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';

export type Channel =
  | 'cash'
  | 'wire'
  | 'ach'
  | 'card'
  | 'p2p'
  | 'transfer'
  | 'swap'
  | 'bridge'
  | 'mixer'
  | 'defi'
  | 'other';

export type Direction = 'in' | 'out' | 'internal' | 'unknown';

export type CounterpartyType =
  | 'individual'
  | 'institution'
  | 'merchant'
  | 'exchange'
  | 'mixer'
  | 'bridge'
  | 'defi_protocol'
  | 'sanctioned'
  | 'unknown';

export type DispositionStatus =
  | 'OPEN'
  | 'REVIEWED'
  | 'ESCALATED'
  | 'FALSE_POSITIVE'
  | 'CONFIRMED_FRAUD';

export interface EntityReviewRecord {
  address: string;
  status: DispositionStatus;
  reviewer: string;
  notes: string;
  updatedAtIso: string;
}

export type JurisdictionId = 'US_FINCEN' | 'EU_AMLD' | 'UK_FCA' | 'FATF_GLOBAL';

export type SensitivityProfileId = 'CONSERVATIVE' | 'STANDARD' | 'AGGRESSIVE';

export type CanonicalField =
  | 'tx_id'
  | 'ts'
  | 'from'
  | 'to'
  | 'amount'
  | 'currency'
  | 'amount_usd'
  | 'channel'
  | 'platform'
  | 'platform_type'
  | 'counterparty_type'
  | 'country'
  | 'direction'
  | 'is_sanctioned'
  | 'is_mixer'
  | 'label';

export type NumberFormatMode = 'AUTO' | 'US' | 'EU';

export interface ColumnMapping {
  fields: Partial<Record<CanonicalField, string>>;
  numberFormat: NumberFormatMode;
  defaultCurrency: string;
}

export interface RejectedRow {
  rowNumber: number;
  reason: string;
  rawPreview: Record<string, string>;
}

export interface DataQualityReport {
  totalRawRows: number;
  validRows: number;
  rejectedRowsCount: number;
  rejectedRowsSample: RejectedRow[];
  unpricedRowsCount: number;
  unpricedCurrencies: string[];
  syntheticAnonEndpoints: number;
  duplicateTxIds: number;
  hasGroundTruthLabels: boolean;
  positiveLabelsCount: number;
  minTimestampMs: number | null;
  maxTimestampMs: number | null;
  uniqueEntitiesCount: number;
  qualityScore: number;
  warnings: string[];
}

export interface CanonicalTransaction {
  /** 0-based index in chronologically sorted dataset */
  idx: number;
  /** 1-based row number in original uploaded file */
  rawRowNumber: number;
  tx_id: string;
  ts: number;
  isoDate: string;
  from: string;
  to: string;
  fromId: number;
  toId: number;
  amount: number;
  currency: string;
  amount_usd: number | null;
  effectiveUsd: number;
  isUnpriced: boolean;
  channel: Channel;
  platform: string;
  platform_type: string;
  counterparty_type: CounterpartyType;
  country: string;
  direction: Direction;
  declaredSanctioned: boolean;
  declaredMixer: boolean;
  /** Independent ground-truth label ONLY for evaluation; NEVER read by rules or ML */
  label: 0 | 1 | null;
}

export interface ScreeningListMeta {
  name: string;
  version: string;
  updatedAt: string;
  source: string;
  sha256: string;
  entriesCount: number;
}

export interface SanctionedEntry {
  address: string;
  entityName: string;
  program: string;
  chain: string;
  sourceId: string;
}

export interface LabeledEntityEntry {
  addressOrPattern: string;
  matchType: 'exact' | 'contains';
  name: string;
  category: 'mixer' | 'bridge' | 'vasp' | 'high_risk';
  chain?: string;
  notes?: string;
}

export interface JurisdictionConfig {
  id: JurisdictionId;
  name: string;
  currency: string;
  ctrThresholdUsd: number;
  travelRuleUsd: number;
  highValueWireUsd: number;
  p2pSingleThresholdUsd: number;
  p2pWindow7dThresholdUsd: number;
  description: string;
  regulatoryCitation: string;
}

export type RuleId =
  | 'R01_SANCTIONS_LIST'
  | 'R02_SANCTIONS_FLAG'
  | 'R03_MIXER_EXPOSURE'
  | 'R04_STRUCT_CASH_AGG'
  | 'R05_STRUCT_NEAR_THRESHOLD'
  | 'R06_STRUCT_MULTI_DAY'
  | 'R07_PASS_THROUGH'
  | 'R08_FAN_OUT'
  | 'R09_FAN_IN'
  | 'R10_VELOCITY_SPIKE'
  | 'R11_DORMANT_BURST'
  | 'R12_ROUND_TRIP'
  | 'R13_CHAIN_HOP'
  | 'R14_PEEL_CHAIN'
  | 'R15_NEW_WALLET_LARGE'
  | 'R16_HV_WIRE_UNVERIFIED'
  | 'R17_P2P_HIGH_VALUE'
  | 'R18_ROUND_AMOUNTS'
  | 'R19_HIGH_RISK_JURIS';

export interface RuleDefinition {
  id: RuleId;
  code: string;
  name: string;
  typology: string;
  severity: RiskTier;
  enabled: boolean;
  weight: number;
  regulatorySource: string;
  description: string;
  limitations: string;
  params: Record<string, number | string | boolean>;
}

export interface TierThresholds {
  critical: number;
  high: number;
  medium: number;
}

export interface EngineConfig {
  jurisdiction: JurisdictionId;
  profile: SensitivityProfileId;
  enableIsolationForest: boolean;
  isolationForestWeightCap: number;
  isolationForestQuantile: number;
  tierThresholds: TierThresholds;
  ruleOverrides?: Partial<
    Record<RuleId, Partial<Pick<RuleDefinition, 'enabled' | 'weight' | 'params'>>>
  >;
  fxRates?: Record<string, number>;
  seed: number;
}

export interface RuleHit {
  ruleId: RuleId;
  code: string;
  name: string;
  typology: string;
  severity: RiskTier;
  /** Effective Noisy-OR probability weight in (0, 1) */
  weight: number;
  /** Marginal score contribution (s_with - s_without) on 0..100 scale */
  deltaScore: number;
  regulatorySource: string;
  narrative: string;
  supportingTxIdxs: number[];
  supportingTxIds: string[];
  involvedEntities: string[];
  windowStartMs?: number;
  windowEndMs?: number;
  metrics: Record<string, number | string>;
}

export interface ScoredTransaction {
  tx: CanonicalTransaction;
  score: number;
  probability: number;
  riskLevel: RiskTier;
  primaryTypology: string;
  hits: RuleHit[];
  anomalyScore: number;
  isAnomalyFlagged: boolean;
}

export interface EntityGraphFeatures {
  entityId: number;
  address: string;
  isSyntheticAnon: boolean;
  inCount: number;
  outCount: number;
  totalInUsd: number;
  totalOutUsd: number;
  uniqueSenders: number;
  uniqueReceivers: number;
  inOutRatio: number;
  amountEntropy: number;
  interArrivalCv: number;
  pageRank: number;
  firstSeenMs: number;
  lastSeenMs: number;
  isolationScore: number;
}

export interface EntityAlert {
  entityId: number;
  address: string;
  score: number;
  riskLevel: RiskTier;
  typologies: string[];
  primaryTypology: string;
  triggeredRules: RuleId[];
  hits: RuleHit[];
  txCount: number;
  flaggedTxCount: number;
  totalInUsd: number;
  totalOutUsd: number;
  totalVolumeUsd: number;
  firstSeenIso: string;
  lastSeenIso: string;
  anomalyScore: number;
  isSanctionedHit: boolean;
  features: EntityGraphFeatures;
  txIdxs: number[];
}

export interface EvaluationPoint {
  threshold: number;
  precision: number;
  recall: number;
  alertRate: number;
}

export interface PerRulePrecision {
  ruleId: RuleId;
  code: string;
  name: string;
  hits: number;
  truePositives: number;
  precision: number;
}

export interface EvaluationReport {
  available: boolean;
  reasonIfUnavailable?: string;
  thresholdScore: number;
  tp: number;
  fp: number;
  tn: number;
  fn: number;
  precision: number;
  recall: number;
  f1: number;
  fpr: number;
  prAuc: number;
  recallAtTop1Pct: number;
  recallAtTop5Pct: number;
  prCurve: EvaluationPoint[];
  perRulePrecision: PerRulePrecision[];
  btlSampleTxIdxs: number[];
}

export interface DailyTimelineBucket {
  date: string;
  totalUsd: number;
  flaggedUsd: number;
  txCount: number;
  alertTxCount: number;
}

export interface AnalysisSummary {
  engineVersion: string;
  analyzedAtIso: string;
  durationMs: number;
  inputSha256?: string;
  config: EngineConfig;
  thresholds: TierThresholds;
  totalTransactions: number;
  totalEntities: number;
  totalVolumeUsd: number;
  txTierCounts: Record<RiskTier, number>;
  entityTierCounts: Record<RiskTier, number>;
  typologyCounts: Record<string, number>;
  ruleHitCounts: Partial<Record<RuleId, number>>;
  dailyTimeline: DailyTimelineBucket[];
  listsMeta: Record<string, ScreeningListMeta>;
  truncationWarnings: string[];
}

export interface AnalysisResult {
  summary: AnalysisSummary;
  quality: DataQualityReport;
  transactions: ScoredTransaction[];
  entityAlerts: EntityAlert[];
  evaluation: EvaluationReport;
}

export interface EgoGraphNode {
  id: string;
  label: string;
  score: number;
  riskLevel: RiskTier;
  isFocal: boolean;
  isSanctioned: boolean;
  totalVolumeUsd: number;
  hop: number;
}

export interface EgoGraphEdge {
  id: string;
  source: string;
  target: string;
  totalUsd: number;
  txCount: number;
  maxScore: number;
  riskLevel: RiskTier;
  channels: string[];
}

export interface EgoGraphData {
  focalAddress: string;
  nodes: EgoGraphNode[];
  edges: EgoGraphEdge[];
}

export type ScanProgressPhase =
  | 'PARSING'
  | 'NORMALISING'
  | 'INDEXING'
  | 'EVALUATING_RULES'
  | 'GRAPH_ANOMALY'
  | 'SCORING'
  | 'COMPLETE';

export interface ScanProgressEvent {
  phase: ScanProgressPhase;
  percent: number;
  message: string;
  processedRows?: number;
  totalRows?: number;
}
