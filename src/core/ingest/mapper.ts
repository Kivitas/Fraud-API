import { isForbiddenKey } from '../normalize/csvSanitize.ts';
import type { CanonicalField, ColumnMapping, NumberFormatMode } from '../types.ts';

const FIELD_ALIASES: ReadonlyArray<readonly [CanonicalField, readonly string[]]> = [
  [
    'tx_id',
    [
      'tx_id',
      'txid',
      'tx_hash',
      'transaction_id',
      'transaction_hash',
      'hash',
      'reference',
      'ref_id',
      'ref',
      'id',
    ],
  ],
  [
    'ts',
    [
      'timestamp',
      'ts',
      'datetime',
      'date_time',
      'block_time',
      'block_timestamp',
      'tx_time',
      'created_at',
      'trans_date',
      'date',
      'time',
    ],
  ],
  [
    'from',
    [
      'from_address',
      'from_addr',
      'sender_address',
      'source_address',
      'from_account',
      'debit_account',
      'from',
      'sender',
      'originator',
      'source',
      'payer',
      'src',
    ],
  ],
  [
    'to',
    [
      'to_address',
      'to_addr',
      'receiver_address',
      'recipient_address',
      'dest_address',
      'destination_address',
      'to_account',
      'credit_account',
      'to',
      'receiver',
      'recipient',
      'beneficiary',
      'destination',
      'payee',
      'dst',
    ],
  ],
  [
    'amount_usd',
    [
      'amount_usd',
      'usd_value',
      'value_usd',
      'usd_amount',
      'amount_in_usd',
      'fiat_value_usd',
      'usd',
    ],
  ],
  ['amount', ['amount', 'value', 'qty', 'quantity', 'tx_amount', 'tx_value', 'volume', 'sum']],
  [
    'currency',
    ['token', 'token_symbol', 'currency', 'asset', 'ccy', 'coin', 'symbol', 'denomination'],
  ],
  [
    'channel',
    [
      'contract_interaction_type',
      'interaction_type',
      'interaction',
      'channel',
      'payment_method',
      'method',
      'tx_type',
      'transaction_type',
      'rail',
      'medium',
      'type',
    ],
  ],
  [
    'platform_type',
    ['platform_type', 'service_type', 'venue_type', 'institution_type', 'entity_type'],
  ],
  [
    'platform',
    ['platform', 'exchange', 'service', 'provider', 'protocol', 'institution', 'venue', 'app'],
  ],
  [
    'counterparty_type',
    ['counterparty_type', 'recipient_type', 'beneficiary_type', 'cp_type'],
  ],
  [
    'country',
    ['country', 'jurisdiction', 'country_code', 'iso_country', 'beneficiary_country', 'geo', 'location'],
  ],
  ['direction', ['direction', 'flow_direction', 'flow', 'dir', 'side']],
  ['is_sanctioned', ['is_sanctioned', 'sanctioned', 'sanction_flag', 'ofac_hit', 'ofac_flag']],
  ['is_mixer', ['is_mixer', 'mixer', 'mixer_flag', 'uses_mixer', 'obfuscated']],
  [
    'label',
    ['label', 'is_fraud', 'is_laundering', 'ground_truth', 'fraud_label', 'suspicious_label', 'fraud', 'target'],
  ],
];

const US_SAMPLE_RE = /^-?[$€£¥₹\s]*\d{1,3}(?:,\d{3})+\.\d{1,6}(?:\s*[A-Z]{2,5})?$/i;
const EU_SAMPLE_RE = /^-?[$€£¥₹\s]*\d{1,3}(?:\.\d{3})+,\d{1,6}(?:\s*[A-Z]{2,5})?$/i;

function normalizeHeader(header: string): string {
  return header
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function detectNumberFormat(
  sampleRows: Record<string, unknown>[] | undefined,
  amountCol: string | undefined,
  amountUsdCol: string | undefined
): NumberFormatMode {
  if (!sampleRows || sampleRows.length === 0) {
    return 'AUTO';
  }
  const cols = [amountCol, amountUsdCol].filter((c): c is string => Boolean(c));
  if (cols.length === 0) return 'AUTO';

  let usHits = 0;
  let euHits = 0;
  const limit = Math.min(sampleRows.length, 200);
  for (let i = 0; i < limit; i++) {
    const row = sampleRows[i];
    if (!row || typeof row !== 'object') continue;
    for (const col of cols) {
      if (isForbiddenKey(col) || !Object.hasOwn(row, col)) continue;
      const val = row[col];
      if (typeof val !== 'string') continue;
      const trimmed = val.trim();
      if (US_SAMPLE_RE.test(trimmed)) usHits++;
      else if (EU_SAMPLE_RE.test(trimmed)) euHits++;
    }
  }

  if (euHits > 0 && usHits === 0) return 'EU';
  if (usHits > 0 && euHits === 0) return 'US';
  return 'AUTO';
}

/**
 * Automatically maps arbitrary ledger headers to Fraud Sentinel canonical fields using
 * priority-ordered alias matching and infers locale number formatting from sample rows.
 */
export function autoDetectColumnMapping(
  headers: string[],
  sampleRows?: Record<string, unknown>[]
): ColumnMapping {
  const cleanHeaders = headers.filter((h) => typeof h === 'string' && h.trim() && !isForbiddenKey(h));
  const normalizedPairs = cleanHeaders.map((raw) => ({
    raw,
    norm: normalizeHeader(raw),
  }));

  const usedHeaders = new Set<string>();
  const fields: Partial<Record<CanonicalField, string>> = {};

  for (const [field, aliases] of FIELD_ALIASES) {
    // 1. Exact alias match in priority order.
    let matched: string | undefined;
    for (const alias of aliases) {
      const hit = normalizedPairs.find((p) => !usedHeaders.has(p.raw) && p.norm === alias);
      if (hit) {
        matched = hit.raw;
        break;
      }
    }

    // 2. Fallback substring match only for long, specific aliases (>= 5 chars) to prevent false hits.
    if (!matched) {
      for (const alias of aliases) {
        if (alias.length < 5) continue;
        const hit = normalizedPairs.find(
          (p) =>
            !usedHeaders.has(p.raw) &&
            (p.norm.startsWith(`${alias}_`) || p.norm.endsWith(`_${alias}`))
        );
        if (hit) {
          matched = hit.raw;
          break;
        }
      }
    }

    if (matched) {
      fields[field] = matched;
      usedHeaders.add(matched);
    }
  }

  // If only a USD value column exists and no native amount column was found, use it for both.
  if (!fields.amount && fields.amount_usd) {
    fields.amount = fields.amount_usd;
  }

  const numberFormat = detectNumberFormat(sampleRows, fields.amount, fields.amount_usd);

  return {
    fields,
    numberFormat,
    defaultCurrency: 'USD',
  };
}
