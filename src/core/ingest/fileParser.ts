import Papa from 'papaparse';
import { readSheet } from 'read-excel-file/universal-single-thread';
import { MAX_COLUMNS, MAX_FILE_SIZE_BYTES, MAX_ROWS } from '../contracts.ts';
import { isForbiddenKey } from '../normalize/csvSanitize.ts';

export interface ParsedFileResult {
  headers: string[];
  rows: Record<string, unknown>[];
  truncated: boolean;
  warnings: string[];
}

function buildSafeHeaders(
  rawHeaderRow: unknown[],
  warnings: string[]
): { headers: string[]; activeColumns: Array<{ index: number; key: string }> } {
  if (rawHeaderRow.length > MAX_COLUMNS) {
    throw new Error(
      `File exceeds maximum allowed column count (${rawHeaderRow.length} > ${MAX_COLUMNS}).`
    );
  }

  const headers: string[] = [];
  const activeColumns: Array<{ index: number; key: string }> = [];
  const seenKeys = new Map<string, number>();
  let droppedForbidden = 0;

  for (let colIdx = 0; colIdx < rawHeaderRow.length; colIdx++) {
    const rawCell = rawHeaderRow[colIdx];
    const baseName = rawCell === null || rawCell === undefined ? '' : String(rawCell).trim();
    const candidate = baseName || `column_${colIdx + 1}`;

    if (isForbiddenKey(candidate)) {
      droppedForbidden++;
      continue;
    }

    const prevCount = seenKeys.get(candidate) ?? 0;
    const key = prevCount === 0 ? candidate : `${candidate}_${prevCount + 1}`;
    seenKeys.set(candidate, prevCount + 1);

    headers.push(key);
    activeColumns.push({ index: colIdx, key });
  }

  if (droppedForbidden > 0) {
    warnings.push(
      `Dropped ${droppedForbidden} unsafe header column(s) (__proto__, constructor, or prototype).`
    );
  }

  return { headers, activeColumns };
}

function assignSafeRow(
  rawRow: unknown[],
  activeColumns: Array<{ index: number; key: string }>
): Record<string, unknown> {
  const obj: Record<string, unknown> = {};
  for (let i = 0; i < activeColumns.length; i++) {
    const { index, key } = activeColumns[i];
    const value = index < rawRow.length ? rawRow[index] : '';
    Object.defineProperty(obj, key, {
      value: value === null || value === undefined ? '' : value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return obj;
}

function rowsFromMatrix(
  matrix: unknown[][],
  maxRows: number,
  initialWarnings: string[]
): ParsedFileResult {
  const warnings = [...initialWarnings];
  const effectiveMaxRows = Math.max(0, Math.min(maxRows, MAX_ROWS));

  // Skip leading completely blank rows before header row.
  let headerIdx = 0;
  while (
    headerIdx < matrix.length &&
    matrix[headerIdx].every((cell) => cell === null || cell === undefined || String(cell).trim() === '')
  ) {
    headerIdx++;
  }

  if (headerIdx >= matrix.length) {
    return { headers: [], rows: [], truncated: false, warnings };
  }

  const { headers, activeColumns } = buildSafeHeaders(matrix[headerIdx], warnings);
  if (headers.length === 0) {
    return { headers: [], rows: [], truncated: false, warnings };
  }

  const rows: Record<string, unknown>[] = [];
  let truncated = false;

  for (let r = headerIdx + 1; r < matrix.length; r++) {
    const rawRow = matrix[r];
    if (
      !Array.isArray(rawRow) ||
      rawRow.every((cell) => cell === null || cell === undefined || String(cell).trim() === '')
    ) {
      continue;
    }

    if (rows.length >= effectiveMaxRows) {
      truncated = true;
      break;
    }

    rows.push(assignSafeRow(rawRow, activeColumns));
  }

  if (truncated) {
    warnings.push(`Row limit reached (${effectiveMaxRows.toLocaleString()} rows). Remaining rows were truncated.`);
  }

  return { headers, rows, truncated, warnings };
}

/**
 * Parses a CSV/TSV string into prototype-safe plain row objects while enforcing
 * `MAX_COLUMNS` and `MAX_ROWS` limits.
 */
export function parseCsvString(
  csvText: string,
  maxRows: number = MAX_ROWS
): ParsedFileResult {
  const warnings: string[] = [];
  const cleanText = csvText.replace(/^\uFEFF/, '');
  if (!cleanText.trim()) {
    return { headers: [], rows: [], truncated: false, warnings };
  }

  // Parse as raw string[][] so PapaParse can never mutate Object.prototype via __proto__ headers.
  const parsed = Papa.parse<string[]>(cleanText, {
    header: false,
    skipEmptyLines: 'greedy',
    dynamicTyping: false,
  });

  if (parsed.errors.length > 0) {
    const sample = parsed.errors
      .slice(0, 3)
      .map((e) => `${e.code}${e.row !== undefined ? ` (row ${e.row + 1})` : ''}: ${e.message}`)
      .join('; ');
    warnings.push(`CSV parser reported ${parsed.errors.length} warning(s): ${sample}`);
  }

  return rowsFromMatrix(parsed.data, maxRows, warnings);
}

function getFileExtension(fileName: string): string {
  const dot = fileName.lastIndexOf('.');
  return dot >= 0 ? fileName.slice(dot).toLowerCase() : '';
}

/**
 * Parses an uploaded `.csv`, `.tsv`, `.txt`, or `.xlsx` ArrayBuffer entirely offline.
 * Enforces `MAX_FILE_SIZE_BYTES`, `MAX_COLUMNS`, and `MAX_ROWS`, and rejects legacy `.xls` BIFF files.
 */
export async function parseUploadedBuffer(
  buffer: ArrayBuffer,
  fileName: string,
  maxRows: number = MAX_ROWS
): Promise<ParsedFileResult> {
  if (buffer.byteLength > MAX_FILE_SIZE_BYTES) {
    const mb = (buffer.byteLength / (1024 * 1024)).toFixed(1);
    const limitMb = (MAX_FILE_SIZE_BYTES / (1024 * 1024)).toFixed(0);
    throw new Error(`File size (${mb} MB) exceeds maximum allowed limit of ${limitMb} MB.`);
  }

  const ext = getFileExtension(fileName);

  if (ext === '.xls') {
    throw new Error(
      'Legacy .xls (BIFF) format is disabled for security; please save as .xlsx or .csv'
    );
  }

  if (ext === '.xlsx') {
    const sheetData = await readSheet(new Uint8Array(buffer));
    return rowsFromMatrix(sheetData as unknown[][], maxRows, []);
  }

  if (ext === '.csv' || ext === '.tsv' || ext === '.txt' || ext === '') {
    const decoder = new TextDecoder('utf-8', { fatal: false });
    const text = decoder.decode(buffer);
    return parseCsvString(text, maxRows);
  }

  throw new Error(
    `Unsupported file format "${ext}". Please upload a .csv, .tsv, .txt, or .xlsx file.`
  );
}
