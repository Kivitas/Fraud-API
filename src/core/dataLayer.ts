import type { DataLayerApi } from './contracts.ts';
import { buildAdjacencyIndex } from './index/adjacency.ts';
import { parseCsvString, parseUploadedBuffer, type ParsedFileResult } from './ingest/fileParser.ts';
import { autoDetectColumnMapping } from './ingest/mapper.ts';
import {
  FATF_CALL_FOR_ACTION,
  FATF_INCREASED_MONITORING,
  HIGH_RISK_COUNTRIES,
  HIGH_RISK_COUNTRIES_META,
} from './lists/highRiskCountries.ts';
import { JURISDICTIONS } from './lists/jurisdictions.ts';
import {
  getScreeningListsMeta,
  lookupBridge,
  lookupMixer,
  lookupSanctionedAddress,
  lookupVasp,
} from './lists/screening.ts';
import { isSyntheticAnonAddress, normalizeAddress } from './normalize/address.ts';
import { parseAmount } from './normalize/amount.ts';
import {
  escapeCsvCell,
  FORBIDDEN_KEYS,
  isForbiddenKey,
  sanitizeObjectKeys,
} from './normalize/csvSanitize.ts';
import { convertToUsd, DEFAULT_FX_RATES, FX_SNAPSHOT_DATE } from './normalize/currency.ts';
import { normalizeRecords } from './normalize/records.ts';
import { MAX_VALID_TIMESTAMP_MS, MIN_VALID_TIMESTAMP_MS, parseTimestampMs } from './normalize/time.ts';

export {
  autoDetectColumnMapping,
  buildAdjacencyIndex,
  convertToUsd,
  DEFAULT_FX_RATES,
  escapeCsvCell,
  FATF_CALL_FOR_ACTION,
  FATF_INCREASED_MONITORING,
  FORBIDDEN_KEYS,
  FX_SNAPSHOT_DATE,
  getScreeningListsMeta,
  HIGH_RISK_COUNTRIES,
  HIGH_RISK_COUNTRIES_META,
  isForbiddenKey,
  isSyntheticAnonAddress,
  JURISDICTIONS,
  lookupBridge,
  lookupMixer,
  lookupSanctionedAddress,
  lookupVasp,
  MAX_VALID_TIMESTAMP_MS,
  MIN_VALID_TIMESTAMP_MS,
  normalizeAddress,
  normalizeRecords,
  parseAmount,
  parseCsvString,
  parseTimestampMs,
  parseUploadedBuffer,
  sanitizeObjectKeys,
};

export type { ParsedFileResult };

export const DATA_LAYER: DataLayerApi = {
  escapeCsvCell,
  autoDetectColumnMapping,
  parseAmount,
  parseTimestampMs,
  normalizeAddress,
  convertToUsd,
  normalizeRecords,
  buildAdjacencyIndex,
  JURISDICTIONS,
  HIGH_RISK_COUNTRIES,
  lookupSanctionedAddress,
  lookupMixer,
  lookupBridge,
  lookupVasp,
  getScreeningListsMeta,
};
