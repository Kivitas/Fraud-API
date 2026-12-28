import { describe, expect, it } from 'vitest';
import writeXlsxFile from 'write-excel-file/universal';
import { MAX_COLUMNS, MAX_FILE_SIZE_BYTES } from '../../src/core/contracts.ts';
import { parseCsvString, parseUploadedBuffer } from '../../src/core/dataLayer.ts';

describe('parseCsvString', () => {
  it('parses UTF-8 BOM CSV with duplicate and empty headers safely', () => {
    const csv = [
      '\uFEFFtx_id,amount,amount,,timestamp',
      'TX-1,100,200,note,2026-12-01T00:00:00Z',
      '',
      'TX-2,300,400,other,2026-12-01T01:00:00Z',
    ].join('\n');

    const parsed = parseCsvString(csv);
    expect(parsed.headers).toEqual(['tx_id', 'amount', 'amount_2', 'column_4', 'timestamp']);
    expect(parsed.rows).toHaveLength(2);
    expect(parsed.truncated).toBe(false);
    expect(parsed.rows[0]).toEqual({
      tx_id: 'TX-1',
      amount: '100',
      amount_2: '200',
      column_4: 'note',
      timestamp: '2026-12-01T00:00:00Z',
    });
  });

  it('drops malicious __proto__, constructor, and prototype headers without polluting Object.prototype', () => {
    const csv = [
      'tx_id,__proto__,constructor,prototype,amount',
      'TX-SAFE,polluted,bad,proto,500',
    ].join('\n');

    const parsed = parseCsvString(csv);
    expect(parsed.headers).toEqual(['tx_id', 'amount']);
    expect(parsed.rows).toHaveLength(1);
    expect(Object.keys(parsed.rows[0])).toEqual(['tx_id', 'amount']);
    expect(parsed.warnings.some((w) => w.includes('unsafe header'))).toBe(true);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('returns empty result for blank input and enforces row and column caps', () => {
    expect(parseCsvString('   \n  ')).toEqual({
      headers: [],
      rows: [],
      truncated: false,
      warnings: [],
    });

    const manyRows = ['id,amount', '1,10', '2,20', '3,30', '4,40'].join('\n');
    const capped = parseCsvString(manyRows, 2);
    expect(capped.rows).toHaveLength(2);
    expect(capped.truncated).toBe(true);
    expect(capped.warnings.some((w) => w.includes('Row limit reached'))).toBe(true);

    const tooManyHeaders = Array.from({ length: MAX_COLUMNS + 1 }, (_, i) => `c${i}`).join(',');
    expect(() => parseCsvString(`${tooManyHeaders}\n1`)).toThrow(/column count/i);
  });
});

describe('parseUploadedBuffer', () => {
  it('round-trips an in-memory .xlsx workbook via write-excel-file/universal', async () => {
    const txDate = new Date(Date.UTC(2026, 11, 15, 10, 0, 0));
    const sheetData = [
      [
        { value: 'tx_id', type: String },
        { value: 'timestamp', type: String },
        { value: 'from', type: String },
        { value: 'to', type: String },
        { value: 'amount', type: String },
        { value: 'currency', type: String },
      ],
      [
        { value: 'TX-XLSX-1', type: String },
        { value: txDate, type: Date, format: 'yyyy-mm-dd' },
        { value: '0xAbCd1234', type: String },
        { value: '0xEf015678', type: String },
        { value: 12500.5, type: Number },
        { value: 'USD', type: String },
      ],
      [
        { value: 'TX-XLSX-2', type: String },
        { value: '2026-12-15T12:00:00Z', type: String },
        { value: 'ACCT-A', type: String },
        { value: 'ACCT-B', type: String },
        { value: 420, type: Number },
        { value: 'EUR', type: String },
      ],
    ];

    const arrayBuffer = await writeXlsxFile(sheetData).toArrayBuffer();
    const parsed = await parseUploadedBuffer(arrayBuffer, 'ledger.xlsx');
    expect(parsed.headers).toEqual(['tx_id', 'timestamp', 'from', 'to', 'amount', 'currency']);
    expect(parsed.rows).toHaveLength(2);
    expect(parsed.rows[0].tx_id).toBe('TX-XLSX-1');
    expect(parsed.rows[0].amount).toBe(12500.5);
    expect(parsed.rows[1].currency).toBe('EUR');
    expect(parsed.truncated).toBe(false);

    const capped = await parseUploadedBuffer(arrayBuffer, 'ledger.xlsx', 1);
    expect(capped.rows).toHaveLength(1);
    expect(capped.truncated).toBe(true);
  });

  it('rejects legacy .xls, unsupported extensions, and oversized files', async () => {
    const empty = new ArrayBuffer(8);
    await expect(parseUploadedBuffer(empty, 'legacy.xls')).rejects.toThrow(/\.xls.*disabled/i);
    await expect(parseUploadedBuffer(empty, 'report.pdf')).rejects.toThrow(/Unsupported file format/i);

    const oversizedStub = { byteLength: MAX_FILE_SIZE_BYTES + 1 } as ArrayBuffer;
    await expect(parseUploadedBuffer(oversizedStub, 'huge.csv')).rejects.toThrow(/exceeds maximum/i);
  });

  it('parses UTF-8 CSV buffers cleanly', async () => {
    const bytes = new TextEncoder().encode('tx_id,amount\nTX-BUF-1,99.5\n');
    const parsed = await parseUploadedBuffer(bytes.buffer, 'sample.csv');
    expect(parsed.rows).toEqual([{ tx_id: 'TX-BUF-1', amount: '99.5' }]);
  });
});
