import { MAX_ROWS, type NormalizedLedgerDataset } from '../contracts.ts';
import { autoDetectColumnMapping } from '../ingest/mapper.ts';
import type {
  CanonicalField,
  CanonicalTransaction,
  Channel,
  ColumnMapping,
  CounterpartyType,
  DataQualityReport,
  Direction,
  RejectedRow,
} from '../types.ts';
import { normalizeAddress } from './address.ts';
import { parseAmount } from './amount.ts';
import { isForbiddenKey } from './csvSanitize.ts';
import { convertToUsd } from './currency.ts';
import { parseTimestampMs } from './time.ts';

const MAX_REJECTED_SAMPLE = 50;
const MAX_PREVIEW_COLUMNS = 8;
const MAX_PREVIEW_VALUE_LEN = 100;

function readSafeCell(row: Record<string, unknown>, col: string | undefined): unknown {
  if (!col || isForbiddenKey(col) || !Object.hasOwn(row, col)) {
    return undefined;
  }
  return row[col];
}

function buildRawPreview(row: Record<string, unknown>): Record<string, string> {
  const preview: Record<string, string> = {};
  const keys = Object.keys(row);
  let count = 0;
  for (let i = 0; i < keys.length && count < MAX_PREVIEW_COLUMNS; i++) {
    const k = keys[i];
    if (isForbiddenKey(k)) continue;
    const raw = row[k];
    const str = raw instanceof Date ? raw.toISOString() : raw === null || raw === undefined ? '' : String(raw);
    Object.defineProperty(preview, k, {
      value: str.length > MAX_PREVIEW_VALUE_LEN ? `${str.slice(0, MAX_PREVIEW_VALUE_LEN)}…` : str,
      enumerable: true,
      writable: true,
      configurable: true,
    });
    count++;
  }
  return preview;
}

function normalizeChannel(raw: unknown): Channel {
  if (raw === null || raw === undefined) return 'other';
  const s = String(raw).trim().toLowerCase();
  if (!s) return 'other';

  if (s === 'cash' || s === 'atm' || s.includes('cash_deposit') || s.includes('cash_withdraw')) {
    return 'cash';
  }
  if (s === 'wire' || s.includes('wire') || s === 'swift' || s === 'sepa' || s === 'rtgs') {
    return 'wire';
  }
  if (s === 'ach' || s.includes('direct_debit') || s.includes('bank_transfer')) {
    return 'ach';
  }
  if (s === 'card' || s.includes('visa') || s.includes('mastercard') || s.includes('debit') || s.includes('credit_card') || s.includes('pos')) {
    return 'card';
  }
  if (s === 'p2p' || s.includes('peer') || s.includes('zelle') || s.includes('venmo')) {
    return 'p2p';
  }
  if (s === 'mixer' || s.includes('mix') || s.includes('tornado') || s.includes('coinjoin') || s.includes('tumbl')) {
    return 'mixer';
  }
  if (s === 'bridge' || s.includes('cross_chain') || s.includes('crosschain') || s.includes('bridg')) {
    return 'bridge';
  }
  if (s === 'swap' || s.includes('dex') || s.includes('uniswap') || s.includes('exchange_swap')) {
    return 'swap';
  }
  if (s === 'defi' || s.includes('stake') || s.includes('lend') || s.includes('borrow') || s.includes('pool') || s.includes('liquidity') || s.includes('contract')) {
    return 'defi';
  }
  if (s === 'transfer' || s.includes('transfer') || s.includes('send') || s.includes('receive') || s === 'erc20' || s === 'native') {
    return 'transfer';
  }
  return 'other';
}

function normalizeCounterpartyType(raw: unknown): CounterpartyType {
  if (raw === null || raw === undefined) return 'unknown';
  const s = String(raw).trim().toLowerCase();
  if (!s) return 'unknown';

  if (s.includes('sanction') || s === 'ofac' || s === 'sdn') return 'sanctioned';
  if (s.includes('mixer') || s.includes('tumbl')) return 'mixer';
  if (s.includes('bridge')) return 'bridge';
  if (s.includes('defi') || s.includes('protocol') || s.includes('dex')) return 'defi_protocol';
  if (s.includes('exchange') || s === 'vasp' || s === 'cex') return 'exchange';
  if (s.includes('institution') || s.includes('bank') || s.includes('corporate') || s.includes('business') || s.includes('company')) {
    return 'institution';
  }
  if (s.includes('merchant') || s.includes('retail') || s.includes('vendor')) return 'merchant';
  if (s.includes('individual') || s.includes('person') || s.includes('wallet') || s.includes('eoa')) {
    return 'individual';
  }
  return 'unknown';
}

function normalizeDirection(raw: unknown): Direction {
  if (raw === null || raw === undefined) return 'unknown';
  const s = String(raw).trim().toLowerCase();
  if (s === 'in' || s === 'inbound' || s === 'incoming' || s === 'credit' || s === 'receive' || s === 'received' || s === 'deposit') {
    return 'in';
  }
  if (s === 'out' || s === 'outbound' || s === 'outgoing' || s === 'debit' || s === 'send' || s === 'sent' || s === 'withdraw' || s === 'withdrawal') {
    return 'out';
  }
  if (s === 'internal' || s === 'self') {
    return 'internal';
  }
  return 'unknown';
}

function parseBooleanFlag(raw: unknown): boolean {
  if (raw === true || raw === 1) return true;
  if (typeof raw !== 'string') return false;
  const s = raw.trim().toLowerCase();
  return s === '1' || s === 'true' || s === 'yes' || s === 'y';
}

function parseGroundTruthLabel(raw: unknown): 0 | 1 | null {
  if (raw === 1 || raw === true) return 1;
  if (raw === 0 || raw === false) return 0;
  if (typeof raw !== 'string') return null;
  const s = raw.trim().toLowerCase();
  if (!s) return null;
  if (s === '1' || s === 'true' || s === 'fraud' || s === 'laundering' || s === 'illicit' || s === 'positive' || s === 'suspicious') {
    return 1;
  }
  if (s === '0' || s === 'false' || s === 'legit' || s === 'legitimate' || s === 'normal' || s === 'licit' || s === 'negative' || s === 'clean') {
    return 0;
  }
  return null;
}

function collectSampleHeaders(rawRows: Record<string, unknown>[]): string[] {
  const seen = new Set<string>();
  const sampleCount = Math.min(rawRows.length, 10);
  for (let i = 0; i < sampleCount; i++) {
    const row = rawRows[i];
    if (!row || typeof row !== 'object') continue;
    for (const k of Object.keys(row)) {
      if (!isForbiddenKey(k)) {
        seen.add(k);
      }
    }
  }
  return Array.from(seen);
}

/**
 * Normalises raw parsed records into chronologically sorted `CanonicalTransaction[]`,
 * dictionary-encodes entity addresses into dense integer IDs `0..V-1`, and emits a
 * comprehensive `DataQualityReport`.
 */
export function normalizeRecords(
  rawRows: Record<string, unknown>[],
  mapping?: Partial<ColumnMapping>,
  customFx?: Record<string, number>
): NormalizedLedgerDataset {
  if (rawRows.length > MAX_ROWS) {
    throw new Error(
      `Dataset exceeds maximum supported row limit (${rawRows.length.toLocaleString()} > ${MAX_ROWS.toLocaleString()}).`
    );
  }

  const headers = collectSampleHeaders(rawRows);
  const auto = autoDetectColumnMapping(headers, rawRows);

  const fields: Partial<Record<CanonicalField, string>> = {
    ...auto.fields,
    ...(mapping?.fields ?? {}),
  };
  const numberFormat = mapping?.numberFormat ?? auto.numberFormat ?? 'AUTO';
  const defaultCurrency = (mapping?.defaultCurrency || auto.defaultCurrency || 'USD')
    .trim()
    .toUpperCase();

  const hasLabelColumn = Boolean(fields.label);
  const validTxs: CanonicalTransaction[] = [];
  const rejectedSample: RejectedRow[] = [];
  let rejectedRowsCount = 0;
  let unpricedRowsCount = 0;
  const unpricedCurrenciesSet = new Set<string>();
  let syntheticAnonEndpoints = 0;
  let duplicateTxIds = 0;
  const seenTxIds = new Set<string>();
  let positiveLabelsCount = 0;
  let observedLabelCount = 0;

  const pushRejected = (rowNumber: number, reason: string, row: Record<string, unknown>) => {
    rejectedRowsCount++;
    if (rejectedSample.length < MAX_REJECTED_SAMPLE) {
      rejectedSample.push({
        rowNumber,
        reason,
        rawPreview: buildRawPreview(row),
      });
    }
  };

  for (let i = 0; i < rawRows.length; i++) {
    const rawRowNumber = i + 1;
    const row = rawRows[i];
    if (!row || typeof row !== 'object') {
      pushRejected(rawRowNumber, 'Malformed non-object row', {});
      continue;
    }

    const ts = parseTimestampMs(readSafeCell(row, fields.ts));
    if (ts === null) {
      pushRejected(rawRowNumber, 'Invalid or missing timestamp', row);
      continue;
    }

    const explicitUsdRaw = fields.amount_usd
      ? parseAmount(readSafeCell(row, fields.amount_usd), numberFormat)
      : null;

    let amount: number | null;
    if (fields.amount) {
      amount = parseAmount(readSafeCell(row, fields.amount), numberFormat);
    } else if (explicitUsdRaw !== null) {
      amount = explicitUsdRaw;
    } else {
      amount = null;
    }

    if (amount === null || !Number.isFinite(amount) || amount <= 0) {
      pushRejected(rawRowNumber, 'Invalid or non-positive amount', row);
      continue;
    }

    const rawCurrency = readSafeCell(row, fields.currency);
    const trimmedCurrency =
      rawCurrency !== null && rawCurrency !== undefined ? String(rawCurrency).trim().toUpperCase() : '';
    const currency =
      trimmedCurrency ||
      (!fields.currency && fields.amount === fields.amount_usd ? 'USD' : defaultCurrency);

    const usdConv = convertToUsd(amount, currency, explicitUsdRaw, customFx);
    if (usdConv.isUnpriced) {
      unpricedRowsCount++;
      if (currency) unpricedCurrenciesSet.add(currency);
    }

    const fromNorm = normalizeAddress(readSafeCell(row, fields.from), `anon:from:${rawRowNumber}`);
    const toNorm = normalizeAddress(readSafeCell(row, fields.to), `anon:to:${rawRowNumber}`);
    if (fromNorm.isSynthetic) syntheticAnonEndpoints++;
    if (toNorm.isSynthetic) syntheticAnonEndpoints++;

    const rawTxId = readSafeCell(row, fields.tx_id);
    const trimmedTxId =
      rawTxId !== null && rawTxId !== undefined ? String(rawTxId).trim() : '';
    const txId = trimmedTxId || `row-${rawRowNumber}`;
    if (seenTxIds.has(txId)) {
      duplicateTxIds++;
    } else {
      seenTxIds.add(txId);
    }

    const label = hasLabelColumn ? parseGroundTruthLabel(readSafeCell(row, fields.label)) : null;
    if (label !== null) {
      observedLabelCount++;
      if (label === 1) positiveLabelsCount++;
    }

    const rawPlatform = readSafeCell(row, fields.platform);
    const rawPlatformType = readSafeCell(row, fields.platform_type);
    const rawCountry = readSafeCell(row, fields.country);

    validTxs.push({
      idx: 0,
      rawRowNumber,
      tx_id: txId,
      ts,
      isoDate: new Date(ts).toISOString(),
      from: fromNorm.address,
      to: toNorm.address,
      fromId: 0,
      toId: 0,
      amount,
      currency,
      amount_usd: usdConv.usd,
      effectiveUsd: usdConv.isUnpriced ? 0 : (usdConv.usd ?? 0),
      isUnpriced: usdConv.isUnpriced,
      channel: normalizeChannel(readSafeCell(row, fields.channel)),
      platform: rawPlatform !== null && rawPlatform !== undefined ? String(rawPlatform).trim() : '',
      platform_type:
        rawPlatformType !== null && rawPlatformType !== undefined
          ? String(rawPlatformType).trim()
          : '',
      counterparty_type: normalizeCounterpartyType(readSafeCell(row, fields.counterparty_type)),
      country: rawCountry !== null && rawCountry !== undefined ? String(rawCountry).trim() : '',
      direction: normalizeDirection(readSafeCell(row, fields.direction)),
      declaredSanctioned: parseBooleanFlag(readSafeCell(row, fields.is_sanctioned)),
      declaredMixer: parseBooleanFlag(readSafeCell(row, fields.is_mixer)),
      label,
    });
  }

  // Sort strictly chronologically by (ts ASC, rawRowNumber ASC) for deterministic CSR windows.
  validTxs.sort((a, b) => a.ts - b.ts || a.rawRowNumber - b.rawRowNumber);

  const entityAddresses: string[] = [];
  const entityToId = new Map<string, number>();

  const getOrAddEntity = (addr: string): number => {
    const existing = entityToId.get(addr);
    if (existing !== undefined) return existing;
    const id = entityAddresses.length;
    entityAddresses.push(addr);
    entityToId.set(addr, id);
    return id;
  };

  let minTimestampMs: number | null = null;
  let maxTimestampMs: number | null = null;

  for (let i = 0; i < validTxs.length; i++) {
    const tx = validTxs[i];
    tx.idx = i;
    tx.fromId = getOrAddEntity(tx.from);
    tx.toId = getOrAddEntity(tx.to);
    if (minTimestampMs === null || tx.ts < minTimestampMs) minTimestampMs = tx.ts;
    if (maxTimestampMs === null || tx.ts > maxTimestampMs) maxTimestampMs = tx.ts;
  }

  const totalRawRows = rawRows.length;
  const validRows = validTxs.length;
  const warnings: string[] = [];

  if (totalRawRows === 0) {
    warnings.push('Dataset contains no rows.');
  }
  if (rejectedRowsCount > 0) {
    warnings.push(
      `Rejected ${rejectedRowsCount.toLocaleString()} row(s) due to invalid/missing timestamps or non-positive amounts.`
    );
  }
  if (unpricedRowsCount > 0) {
    warnings.push(
      `${unpricedRowsCount.toLocaleString()} row(s) could not be priced in USD (${Array.from(
        unpricedCurrenciesSet
      )
        .sort()
        .join(', ')}).`
    );
  }
  if (syntheticAnonEndpoints > 0) {
    warnings.push(
      `${syntheticAnonEndpoints.toLocaleString()} missing/placeholder counterparty endpoint(s) were isolated with unique synthetic IDs.`
    );
  }
  if (duplicateTxIds > 0) {
    warnings.push(`Detected ${duplicateTxIds.toLocaleString()} duplicate transaction ID(s).`);
  }

  let qualityScore = 0;
  if (totalRawRows > 0 && validRows > 0) {
    const rejectedPenalty = Math.min(40, (rejectedRowsCount / totalRawRows) * 60);
    const unpricedPenalty = Math.min(25, (unpricedRowsCount / validRows) * 35);
    const anonPenalty = Math.min(20, (syntheticAnonEndpoints / (validRows * 2)) * 40);
    const dupPenalty = Math.min(15, (duplicateTxIds / validRows) * 30);
    qualityScore = Math.max(
      0,
      Math.min(100, Math.round(100 - rejectedPenalty - unpricedPenalty - anonPenalty - dupPenalty))
    );
  }

  const quality: DataQualityReport = {
    totalRawRows,
    validRows,
    rejectedRowsCount,
    rejectedRowsSample: rejectedSample,
    unpricedRowsCount,
    unpricedCurrencies: Array.from(unpricedCurrenciesSet).sort(),
    syntheticAnonEndpoints,
    duplicateTxIds,
    hasGroundTruthLabels: hasLabelColumn && observedLabelCount > 0,
    positiveLabelsCount,
    minTimestampMs,
    maxTimestampMs,
    uniqueEntitiesCount: entityAddresses.length,
    qualityScore,
    warnings,
  };

  return {
    transactions: validTxs,
    entityAddresses,
    entityToId,
    quality,
  };
}
