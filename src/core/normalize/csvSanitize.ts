export const FORBIDDEN_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

export function isForbiddenKey(key: string): boolean {
  return FORBIDDEN_KEYS.has(key);
}

/**
 * Creates a plain object containing only own, non-forbidden string keys using
 * `Object.defineProperty` so prototype setters can never be invoked.
 */
export function sanitizeObjectKeys<T>(input: T): T {
  if (input === null || typeof input !== 'object') {
    return input;
  }
  if (Array.isArray(input)) {
    return input.map((item) => sanitizeObjectKeys(item)) as unknown as T;
  }
  if (input instanceof Date || ArrayBuffer.isView(input) || input instanceof ArrayBuffer) {
    return input;
  }

  const out: Record<string, unknown> = {};
  for (const key of Object.keys(input as Record<string, unknown>)) {
    if (isForbiddenKey(key)) {
      continue;
    }
    const value = (input as Record<string, unknown>)[key];
    Object.defineProperty(out, key, {
      value: sanitizeObjectKeys(value),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return out as T;
}

const SAFE_NEGATIVE_DECIMAL_RE = /^-\d+(\.\d+)?$/;
const DANGEROUS_FORMULA_PREFIX_RE = /^[=+@\t\r]/;

/**
 * Formats a value as an RFC 4180 CSV cell with OWASP formula-injection protection.
 * Any value starting with `=`, `+`, `@`, `\t`, `\r` (ignoring leading spaces),
 * or `-` when not a plain finite decimal literal (e.g. `-125.50`), is prefixed
 * with a single quote (`'`).
 */
export function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) {
    return '';
  }

  let str = String(value);
  const leadingSpacesTrimmed = str.replace(/^ +/, '');

  if (
    DANGEROUS_FORMULA_PREFIX_RE.test(str) ||
    DANGEROUS_FORMULA_PREFIX_RE.test(leadingSpacesTrimmed) ||
    (leadingSpacesTrimmed.startsWith('-') && !SAFE_NEGATIVE_DECIMAL_RE.test(str))
  ) {
    str = `'${str}`;
  }

  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}
