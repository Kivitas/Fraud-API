export const MIN_VALID_TIMESTAMP_MS = Date.UTC(1990, 0, 1);
export const MAX_VALID_TIMESTAMP_MS = Date.UTC(2100, 0, 1);

const EXCEL_EPOCH_OFFSET_DAYS = 25569; // 1970-01-01 in Excel 1900 date system
const MS_PER_DAY = 86_400_000;

const UNIX_SECONDS_MIN = 1_000_000_000; // 2001-09-09
const UNIX_SECONDS_MAX = 4_000_000_000; // 2096-10-02
const UNIX_MS_MIN = 1_000_000_000_000; // 2001-09-09
const UNIX_MS_MAX = 4_000_000_000_000; // 2096-10-02
const EXCEL_SERIAL_MIN = 25569; // 1970-01-01
const EXCEL_SERIAL_MAX = 73050; // 2099-12-31

const ISO_OR_SQL_DATETIME_RE =
  /^(\d{4})[-/](\d{2})[-/](\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-]\d{2}:?\d{2})?)?$/i;

const PURE_NUMBER_RE = /^\d+(?:\.\d+)?$/;

function inValidRange(ms: number): number | null {
  if (!Number.isFinite(ms)) return null;
  if (ms < MIN_VALID_TIMESTAMP_MS || ms > MAX_VALID_TIMESTAMP_MS) {
    return null;
  }
  return ms;
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const check = new Date(Date.UTC(year, month - 1, day));
  return (
    check.getUTCFullYear() === year &&
    check.getUTCMonth() === month - 1 &&
    check.getUTCDate() === day
  );
}

function parseNumericTimestamp(n: number): number | null {
  if (!Number.isFinite(n)) return null;
  if (n >= UNIX_MS_MIN && n <= UNIX_MS_MAX) {
    return inValidRange(Math.round(n));
  }
  if (n >= UNIX_SECONDS_MIN && n <= UNIX_SECONDS_MAX) {
    return inValidRange(Math.round(n * 1000));
  }
  if (n >= EXCEL_SERIAL_MIN && n <= EXCEL_SERIAL_MAX) {
    return inValidRange(Math.round((n - EXCEL_EPOCH_OFFSET_DAYS) * MS_PER_DAY));
  }
  return null;
}

/**
 * Strictly parses timestamps into Unix epoch milliseconds in `[1990-01-01, 2100-01-01]`.
 * Never falls back to `Date.now()`. Returns `null` for missing, invalid, or out-of-range inputs.
 */
export function parseTimestampMs(raw: unknown): number | null {
  if (raw === null || raw === undefined || typeof raw === 'boolean') {
    return null;
  }

  if (raw instanceof Date) {
    return inValidRange(raw.getTime());
  }

  if (typeof raw === 'number') {
    return parseNumericTimestamp(raw);
  }

  if (typeof raw !== 'string') {
    return null;
  }

  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (PURE_NUMBER_RE.test(trimmed)) {
    return parseNumericTimestamp(Number(trimmed));
  }

  const m = trimmed.match(ISO_OR_SQL_DATETIME_RE);
  if (!m) {
    return null;
  }

  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (!isValidCalendarDate(year, month, day)) {
    return null;
  }

  const hour = m[4] !== undefined ? Number(m[4]) : 0;
  const minute = m[5] !== undefined ? Number(m[5]) : 0;
  const second = m[6] !== undefined ? Number(m[6]) : 0;
  const msStr = m[7] !== undefined ? m[7].slice(0, 3).padEnd(3, '0') : '000';
  const millisecond = Number(msStr);
  const tzRaw = m[8];

  if (hour > 23 || minute > 59 || second > 59) {
    return null;
  }

  let utcMs = Date.UTC(year, month - 1, day, hour, minute, second, millisecond);
  if (tzRaw && tzRaw.toUpperCase() !== 'Z') {
    const sign = tzRaw.startsWith('-') ? -1 : 1;
    const digits = tzRaw.slice(1).replace(':', '');
    const tzHours = Number(digits.slice(0, 2));
    const tzMinutes = Number(digits.slice(2, 4));
    if (tzHours > 23 || tzMinutes > 59) {
      return null;
    }
    const offsetMs = sign * (tzHours * 60 + tzMinutes) * 60_000;
    utcMs -= offsetMs;
  }

  return inValidRange(utcMs);
}
