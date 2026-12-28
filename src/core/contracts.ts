import type {
  AnalysisResult,
  CanonicalTransaction,
  ColumnMapping,
  DataQualityReport,
  EgoGraphData,
  EngineConfig,
  JurisdictionConfig,
  JurisdictionId,
  LabeledEntityEntry,
  NumberFormatMode,
  RiskTier,
  RuleDefinition,
  SanctionedEntry,
  ScanProgressEvent,
  ScreeningListMeta,
  TierThresholds,
} from './types.ts';

export const MAX_FILE_SIZE_BYTES = 100 * 1024 * 1024; // 100 MB
export const MAX_ROWS = 2_000_000;
export const MAX_COLUMNS = 200;

export interface NormalizedLedgerDataset {
  transactions: CanonicalTransaction[];
  entityAddresses: string[];
  entityToId: Map<string, number>;
  quality: DataQualityReport;
}

/**
 * Compressed Sparse Row (CSR) time-sorted per-entity transaction adjacency index.
 * Because `transactions` are sorted chronologically by `(ts ASC, rawRowNumber ASC)`,
 * every slice `getOutTxIdxs(e)` and `getInTxIdxs(e)` is also strictly sorted by timestamp.
 */
export interface LedgerAdjacencyIndex {
  numEntities: number;
  numTransactions: number;
  entityAddresses: string[];
  isSyntheticEntity: Uint8Array;
  outOffsets: Int32Array;
  outTxIdxs: Int32Array;
  inOffsets: Int32Array;
  inTxIdxs: Int32Array;
  getOutTxIdxs(entityId: number): Int32Array;
  getInTxIdxs(entityId: number): Int32Array;
}

export interface DataLayerApi {
  escapeCsvCell(value: unknown): string;
  autoDetectColumnMapping(
    headers: string[],
    sampleRows?: Record<string, unknown>[]
  ): ColumnMapping;
  parseAmount(raw: unknown, format?: NumberFormatMode): number | null;
  parseTimestampMs(raw: unknown): number | null;
  normalizeAddress(
    raw: unknown,
    fallbackSyntheticId: string
  ): { address: string; isSynthetic: boolean };
  convertToUsd(
    amount: number,
    currency: string,
    explicitUsd: number | null,
    customFx?: Record<string, number>
  ): { usd: number | null; isUnpriced: boolean };
  normalizeRecords(
    rawRows: Record<string, unknown>[],
    mapping?: Partial<ColumnMapping>,
    customFx?: Record<string, number>
  ): NormalizedLedgerDataset;
  buildAdjacencyIndex(
    transactions: CanonicalTransaction[],
    entityAddresses: string[]
  ): LedgerAdjacencyIndex;
  JURISDICTIONS: Record<JurisdictionId, JurisdictionConfig>;
  HIGH_RISK_COUNTRIES: ReadonlySet<string>;
  lookupSanctionedAddress(address: string): SanctionedEntry | null;
  lookupMixer(address: string, platform?: string): LabeledEntityEntry | null;
  lookupBridge(address: string, platform?: string): LabeledEntityEntry | null;
  lookupVasp(address: string, platform?: string): LabeledEntityEntry | null;
  getScreeningListsMeta(): Record<string, ScreeningListMeta>;
}

export interface EngineApi {
  DEFAULT_RULES: readonly RuleDefinition[];
  getEffectiveRules(config: EngineConfig): RuleDefinition[];
  analyzeNormalizedLedger(
    normalized: NormalizedLedgerDataset,
    config?: Partial<EngineConfig>,
    onProgress?: (ev: ScanProgressEvent) => void,
    inputSha256?: string
  ): AnalysisResult;
  analyzeRawRecords(
    rawRows: Record<string, unknown>[],
    options?: {
      mapping?: Partial<ColumnMapping>;
      config?: Partial<EngineConfig>;
      onProgress?: (ev: ScanProgressEvent) => void;
      inputSha256?: string;
    }
  ): AnalysisResult;
  simulateThresholdWhatIf(
    result: AnalysisResult,
    thresholds: TierThresholds
  ): {
    txTierCounts: Record<RiskTier, number>;
    entityTierCounts: Record<RiskTier, number>;
    alertRatePct: number;
  };
  buildEgoGraph(
    result: AnalysisResult,
    focalAddress: string,
    hops?: 1 | 2,
    maxNodes?: number
  ): EgoGraphData;
  generateDemoLedger(options?: {
    seed?: number;
    includeGroundTruthLabels?: boolean;
    normalCount?: number;
  }): Record<string, unknown>[];
}
