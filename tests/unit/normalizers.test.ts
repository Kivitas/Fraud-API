import { describe, expect, it } from 'vitest';
import {
  autoDetectColumnMapping,
  convertToUsd,
  escapeCsvCell,
  isSyntheticAnonAddress,
  normalizeAddress,
  normalizeRecords,
  parseAmount,
  parseTimestampMs,
  sanitizeObjectKeys,
} from '../../src/core/dataLayer.ts';

describe('parseAmount', () => {
  it('parses US formatted amounts, symbols, codes, and accounting negatives', () => {
    expect(parseAmount('1,200.50')).toBe(1200.5);
    expect(parseAmount('$9,500')).toBe(9500);
    expect(parseAmount('(1,200.50)')).toBe(-1200.5);
    expect(parseAmount('($1,200.50)')).toBe(-1200.5);
    expect(parseAmount('$(1,200.50)')).toBe(-1200.5);
    expect(parseAmount('-$1,200.50')).toBe(-1200.5);
    expect(parseAmount('$-1,200.50')).toBe(-1200.5);
    expect(parseAmount('+€50')).toBe(50);
    expect(parseAmount('USD 10,250.75')).toBe(10250.75);
    expect(parseAmount('1,200.50 USDC')).toBe(1200.5);
    expect(parseAmount('£4,000.25')).toBe(4000.25);
    expect(parseAmount('₹1,000.25')).toBe(1000.25);
    expect(parseAmount('\u22121,200.50')).toBe(-1200.5);
    expect(parseAmount('.75')).toBe(0.75);
  });

  it('parses EU formatted amounts and space-grouped values', () => {
    expect(parseAmount('1.234,56')).toBe(1234.56);
    expect(parseAmount('1.234.567,89')).toBe(1234567.89);
    expect(parseAmount('€ 10 000,00')).toBe(10000);
    expect(parseAmount('€\u00A010\u202F000,50')).toBe(10000.5);
    expect(parseAmount('123,45')).toBe(123.45);
    expect(parseAmount('1.234.567')).toBe(1234567);
    expect(parseAmount('1.234', 'EU')).toBe(1234);
    expect(parseAmount('1.234', 'US')).toBe(1.234);
    expect(parseAmount('1,234', 'EU')).toBe(1.234);
    expect(parseAmount('1,234', 'US')).toBe(1234);
    expect(parseAmount('1.234,56', 'US')).toBeNull();
    expect(parseAmount('1,234.56', 'EU')).toBeNull();
  });

  it('handles scientific notation, numeric primitives, and rejects invalid inputs', () => {
    expect(parseAmount('1e5')).toBe(100000);
    expect(parseAmount('1.25e-3')).toBe(0.00125);
    expect(parseAmount('2.5E+4')).toBe(25000);
    expect(parseAmount(0)).toBe(0);
    expect(parseAmount(-0) === 0).toBe(true);
    expect(parseAmount('-0')).toBe(0);
    expect(parseAmount(42.75)).toBe(42.75);
    expect(parseAmount(Number.NaN)).toBeNull();
    expect(parseAmount(Number.POSITIVE_INFINITY)).toBeNull();
    expect(parseAmount('')).toBeNull();
    expect(parseAmount('   ')).toBeNull();
    expect(parseAmount('not-a-number')).toBeNull();
    expect(parseAmount('1,2,3.4.5')).toBeNull();
    expect(parseAmount('--100')).toBeNull();
    expect(parseAmount('100-')).toBeNull();
    expect(parseAmount(null)).toBeNull();
    expect(parseAmount(undefined)).toBeNull();
    expect(parseAmount(true)).toBeNull();
    expect(parseAmount({})).toBeNull();
  });
});

describe('parseTimestampMs', () => {
  it('parses ISO, SQL datetime, slash dates, timezone offsets, Unix s/ms, and Excel serials', () => {
    const expected = Date.UTC(2026, 11, 15, 10, 30, 0);
    expect(parseTimestampMs('2026-12-15T10:30:00Z')).toBe(expected);
    expect(parseTimestampMs('2026-12-15 10:30:00')).toBe(expected);
    expect(parseTimestampMs('2026/12/15 10:30:00')).toBe(expected);
    expect(parseTimestampMs('2026-12-15T16:00:00+05:30')).toBe(expected);
    expect(parseTimestampMs('2026-12-15T05:30:00-0500')).toBe(expected);
    expect(parseTimestampMs('2026-12-15')).toBe(Date.UTC(2026, 11, 15, 0, 0, 0));
    expect(parseTimestampMs(expected)).toBe(expected);
    expect(parseTimestampMs(String(expected))).toBe(expected);
    expect(parseTimestampMs(Math.floor(expected / 1000))).toBe(expected);
    expect(parseTimestampMs(String(Math.floor(expected / 1000)))).toBe(expected);
    // 2026-12-15 in Excel 1900 serial date system
    const excelSerial = Date.UTC(2026, 11, 15) / 86_400_000 + 25569;
    expect(parseTimestampMs(excelSerial)).toBe(Date.UTC(2026, 11, 15, 0, 0, 0));
    expect(parseTimestampMs(new Date(expected))).toBe(expected);
    // Leap day valid
    expect(parseTimestampMs('2024-02-29T12:00:00Z')).toBe(Date.UTC(2024, 1, 29, 12, 0, 0));
  });

  it('rejects invalid calendar dates, out-of-range years, and garbage without Date.now fallback', () => {
    expect(parseTimestampMs('2026-02-30')).toBeNull();
    expect(parseTimestampMs('2026-02-29')).toBeNull();
    expect(parseTimestampMs('2026-04-31T00:00:00Z')).toBeNull();
    expect(parseTimestampMs('2026-13-01')).toBeNull();
    expect(parseTimestampMs('2026-12-15T25:00:00Z')).toBeNull();
    expect(parseTimestampMs('2026-12-15T12:60:00Z')).toBeNull();
    expect(parseTimestampMs('2026-12-15T12:00:00+25:00')).toBeNull();
    expect(parseTimestampMs('1989-12-31T23:59:59Z')).toBeNull();
    expect(parseTimestampMs('2101-01-01T00:00:00Z')).toBeNull();
    expect(parseTimestampMs('not-a-date')).toBeNull();
    expect(parseTimestampMs('')).toBeNull();
    expect(parseTimestampMs(null)).toBeNull();
    expect(parseTimestampMs(undefined)).toBeNull();
    expect(parseTimestampMs(false)).toBeNull();
    expect(parseTimestampMs(123)).toBeNull();
    expect(parseTimestampMs(new Date('invalid'))).toBeNull();
  });
});

describe('normalizeAddress', () => {
  it('lowercases EVM hex addresses and preserves non-EVM account strings', () => {
    expect(normalizeAddress('0xAbCdEf1234', 'anon:from:1')).toEqual({
      address: '0xabcdef1234',
      isSynthetic: false,
    });
    expect(normalizeAddress('  ACCT-PAYROLL-01  ', 'anon:from:2')).toEqual({
      address: 'ACCT-PAYROLL-01',
      isSynthetic: false,
    });
    expect(normalizeAddress('1BvJRBRp9ZZ6zLyuZaZsV7g3xP6JokdZQW', 'anon:from:3')).toEqual({
      address: '1BvJRBRp9ZZ6zLyuZaZsV7g3xP6JokdZQW',
      isSynthetic: false,
    });
  });

  it('replaces missing or placeholder endpoints with unique synthetic anon IDs', () => {
    for (const placeholder of ['', 'unknown', 'UNKNOWN', 'null', 'N/A', 'none', 'nil', '-', 'anonymous', null, undefined]) {
      const res = normalizeAddress(placeholder, 'anon:from:9');
      expect(res).toEqual({ address: 'anon:from:9', isSynthetic: true });
      expect(isSyntheticAnonAddress(res.address)).toBe(true);
    }

    const ds = normalizeRecords([
      { ts: '2026-12-01T00:00:00Z', from: 'unknown', to: 'MERCH-1', amount: 100, currency: 'USD' },
      { ts: '2026-12-01T01:00:00Z', from: 'unknown', to: 'MERCH-1', amount: 100, currency: 'USD' },
    ]);
    expect(ds.transactions[0].from).not.toBe(ds.transactions[1].from);
    expect(ds.quality.syntheticAnonEndpoints).toBe(2);
  });
});

describe('convertToUsd', () => {
  it('prefers explicit USD, converts FX fiat/crypto, and respects custom FX rates', () => {
    expect(convertToUsd(5, 'ETH', 12345)).toEqual({ usd: 12345, isUnpriced: false });
    expect(convertToUsd(1000, 'EUR', null)).toEqual({ usd: 1080, isUnpriced: false });
    expect(convertToUsd(1000, 'GBP', null)).toEqual({ usd: 1270, isUnpriced: false });
    expect(convertToUsd(2, 'ETH', null)).toEqual({ usd: 7100, isUnpriced: false });
    expect(convertToUsd(100, 'USDC', null)).toEqual({ usd: 100, isUnpriced: false });
    expect(convertToUsd(10, 'MYTOK', null, { MYTOK: 2.5 })).toEqual({ usd: 25, isUnpriced: false });
    expect(convertToUsd(10, 'EUR', null, { EUR: 1.2 })).toEqual({ usd: 12, isUnpriced: false });
  });

  it('marks unknown tokens and invalid FX inputs as unpriced instead of assuming 1:1 USD', () => {
    expect(convertToUsd(500, 'UNKNOWNCOIN', null)).toEqual({ usd: null, isUnpriced: true });
    expect(convertToUsd(500, '', null)).toEqual({ usd: null, isUnpriced: true });
    expect(convertToUsd(500, 'BADFX', null, { BADFX: -1 })).toEqual({ usd: null, isUnpriced: true });
    expect(convertToUsd(Number.NaN, 'USD', null)).toEqual({ usd: null, isUnpriced: true });
  });
});

describe('escapeCsvCell', () => {
  it('neutralizes OWASP formula injection payloads including leading-space variants', () => {
    expect(escapeCsvCell("=cmd|' /C calc'!A0")).toBe("'=cmd|' /C calc'!A0");
    expect(escapeCsvCell('+1+1')).toBe("'+1+1");
    expect(escapeCsvCell('-2+3')).toBe("'-2+3");
    expect(escapeCsvCell('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(escapeCsvCell('  =1+1')).toBe("'  =1+1");
    expect(escapeCsvCell('   +2+2')).toBe("'   +2+2");
    expect(escapeCsvCell('\t=1+1')).toBe("'\t=1+1");
    expect(escapeCsvCell('\r=1+1')).toBe("\"'\\r=1+1\"".replace('\\r', '\r'));
    expect(escapeCsvCell('  -cmd')).toBe("'  -cmd");
  });

  it('preserves plain negative decimals and applies RFC 4180 quoting', () => {
    expect(escapeCsvCell(-125.5)).toBe('-125.5');
    expect(escapeCsvCell('-125.50')).toBe('-125.50');
    expect(escapeCsvCell('hello, world')).toBe('"hello, world"');
    expect(escapeCsvCell('say "hi"')).toBe('"say ""hi"""');
    expect(escapeCsvCell('line1\nline2')).toBe('"line1\nline2"');
    expect(escapeCsvCell(null)).toBe('');
    expect(escapeCsvCell(undefined)).toBe('');
  });
});

describe('sanitizeObjectKeys', () => {
  it('strips __proto__, constructor, and prototype keys recursively without polluting Object.prototype', () => {
    const payload = JSON.parse(
      '{"safe":"ok","__proto__":{"polluted":true},"nested":{"constructor":{"bad":1},"prototype":"x","keep":42},"arr":[{"__proto__":{"a":1},"v":1}]}'
    );
    const cleaned = sanitizeObjectKeys(payload) as Record<string, unknown>;
    expect(cleaned.safe).toBe('ok');
    expect(Object.hasOwn(cleaned, '__proto__')).toBe(false);
    const nested = cleaned.nested as Record<string, unknown>;
    expect(Object.hasOwn(nested, 'constructor')).toBe(false);
    expect(Object.hasOwn(nested, 'prototype')).toBe(false);
    expect(nested.keep).toBe(42);
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined();
    const dt = new Date('2026-12-01T00:00:00Z');
    expect(sanitizeObjectKeys(dt)).toBe(dt);
  });
});

describe('autoDetectColumnMapping', () => {
  it('maps canonical aliases, ignores forbidden headers, and infers EU/US number formats', () => {
    const mappingEu = autoDetectColumnMapping(
      ['__proto__', 'constructor', 'tx_hash', 'block_timestamp', 'sender_address', 'recipient_address', 'usd_value', 'token_symbol', 'payment_method', 'ofac_flag', 'is_laundering'],
      [{ usd_value: '1.234,56' }]
    );
    expect(mappingEu.fields.tx_id).toBe('tx_hash');
    expect(mappingEu.fields.ts).toBe('block_timestamp');
    expect(mappingEu.fields.from).toBe('sender_address');
    expect(mappingEu.fields.to).toBe('recipient_address');
    expect(mappingEu.fields.amount_usd).toBe('usd_value');
    expect(mappingEu.fields.amount).toBe('usd_value');
    expect(mappingEu.fields.currency).toBe('token_symbol');
    expect(mappingEu.fields.channel).toBe('payment_method');
    expect(mappingEu.fields.is_sanctioned).toBe('ofac_flag');
    expect(mappingEu.fields.label).toBe('is_laundering');
    expect(mappingEu.numberFormat).toBe('EU');

    const mappingUs = autoDetectColumnMapping(['amount'], [{ amount: '$12,345.67' }]);
    expect(mappingUs.numberFormat).toBe('US');
  });
});
