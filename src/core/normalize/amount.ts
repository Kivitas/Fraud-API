import type { NumberFormatMode } from '../types.ts';

const UNICODE_SPACES_RE = /[\u00A0\u2007\u202F\u2009\u200A]/g;
const CURRENCY_SYMBOL_RE = /[$€£¥₹₽₩₺₴₪₫₱฿₿¢]/g;
const LEADING_CURRENCY_CODE_RE = /^(?:USD|EUR|GBP|CHF|JPY|CAD|AUD|SGD|AED|INR|CNY|RMB|HKD|NZD|SEK|NOK|DKK|PLN|ZAR|BRL|MXN|KRW|USDC|USDT|DAI|PYUSD|BTC|WBTC|XBT|ETH|WETH|SOL|BNB|XMR|TRX|MATIC|POL|AVAX|ARB|OP)\s*/i;
const TRAILING_CURRENCY_CODE_RE = /\s*(?:USD|EUR|GBP|CHF|JPY|CAD|AUD|SGD|AED|INR|CNY|RMB|HKD|NZD|SEK|NOK|DKK|PLN|ZAR|BRL|MXN|KRW|USDC|USDT|DAI|PYUSD|BTC|WBTC|XBT|ETH|WETH|SOL|BNB|XMR|TRX|MATIC|POL|AVAX|ARB|OP)$/i;

const US_STRICT_RE = /^(?:\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?|\.\d+)$/;
const EU_STRICT_RE = /^(?:\d{1,3}(?:\.\d{3})+(?:,\d+)?|\d+(?:,\d+)?|,\d+)$/;
const AUTO_US_MIXED_RE = /^\d{1,3}(?:,\d{3})*\.\d+$/;
const AUTO_EU_MIXED_RE = /^\d{1,3}(?:\.\d{3})*,\d+$/;
const SCIENTIFIC_RE = /^\d+(?:\.\d+)?[eE][+-]?\d+$/;

function parseFormattedMagnitude(clean: string, format: NumberFormatMode): number | null {
  if (!clean) return null;

  // Reject any unexpected characters early.
  if (!/^[0-9.,eE+\- ]+$/.test(clean)) {
    return null;
  }

  // Handle pure scientific notation without grouping separators.
  if (SCIENTIFIC_RE.test(clean)) {
    const n = Number(clean);
    return Number.isFinite(n) ? n : null;
  }

  // Remove internal spaces only when used as digit group separators (e.g., "1 234,56").
  const compact = clean.includes(' ')
    ? clean.replace(/(?<=\d) (?=\d{3}(?:\D|$))/g, '')
    : clean;

  if (compact.includes(' ') || /[eE+-]/.test(compact)) {
    return null;
  }

  const hasComma = compact.includes(',');
  const hasDot = compact.includes('.');

  if (format === 'US') {
    if (!US_STRICT_RE.test(compact)) return null;
    const n = Number(compact.replace(/,/g, ''));
    return Number.isFinite(n) ? n : null;
  }

  if (format === 'EU') {
    if (!EU_STRICT_RE.test(compact)) return null;
    const n = Number(compact.replace(/\./g, '').replace(',', '.'));
    return Number.isFinite(n) ? n : null;
  }

  // AUTO detection
  if (hasComma && hasDot) {
    const lastComma = compact.lastIndexOf(',');
    const lastDot = compact.lastIndexOf('.');
    if (lastDot > lastComma) {
      if (!AUTO_US_MIXED_RE.test(compact) && !/^\d+,\d+\.\d+$/.test(compact)) {
        // Fallback: reject malformed mixed strings like "1,2,3.4.5"
        const dotParts = compact.split('.');
        if (dotParts.length !== 2) return null;
        if (!/^\d{1,3}(?:,\d{3})+$/.test(dotParts[0])) return null;
      }
      const n = Number(compact.replace(/,/g, ''));
      return Number.isFinite(n) ? n : null;
    } else {
      if (!AUTO_EU_MIXED_RE.test(compact)) {
        const commaParts = compact.split(',');
        if (commaParts.length !== 2) return null;
        if (!/^\d{1,3}(?:\.\d{3})+$/.test(commaParts[0])) return null;
      }
      const n = Number(compact.replace(/\./g, '').replace(',', '.'));
      return Number.isFinite(n) ? n : null;
    }
  }

  if (hasComma) {
    const commaParts = compact.split(',');
    if (commaParts.length > 2) {
      if (!/^\d{1,3}(?:,\d{3})+$/.test(compact)) return null;
      const n = Number(compact.replace(/,/g, ''));
      return Number.isFinite(n) ? n : null;
    }
    // Single comma: 1..3 digits followed by exactly 3 digits -> thousands separator ("9,500", "10,000").
    const [intPart, fracPart] = commaParts;
    if (/^\d{1,3}$/.test(intPart) && /^\d{3}$/.test(fracPart)) {
      const n = Number(`${intPart}${fracPart}`);
      return Number.isFinite(n) ? n : null;
    }
    if (!/^\d*,\d+$/.test(compact)) return null;
    const n = Number(compact.replace(',', '.'));
    return Number.isFinite(n) ? n : null;
  }

  if (hasDot) {
    const dotParts = compact.split('.');
    if (dotParts.length > 2) {
      if (!/^\d{1,3}(?:\.\d{3})+$/.test(compact)) return null;
      const n = Number(compact.replace(/\./g, ''));
      return Number.isFinite(n) ? n : null;
    }
    if (!/^(?:\d+\.\d+|\.\d+)$/.test(compact)) return null;
    const n = Number(compact);
    return Number.isFinite(n) ? n : null;
  }

  if (!/^\d+$/.test(compact)) return null;
  const n = Number(compact);
  return Number.isFinite(n) ? n : null;
}

/**
 * Parses numeric or formatted currency strings into exact signed finite numbers.
 * Supports US (`1,234.56`), EU (`1.234,56`), and AUTO locale detection, currency symbols/codes,
 * non-breaking spaces, and accounting negatives like `(1,200.50)`.
 * Returns `null` for empty or unparseable values.
 */
export function parseAmount(raw: unknown, format: NumberFormatMode = 'AUTO'): number | null {
  if (raw === null || raw === undefined || typeof raw === 'boolean') {
    return null;
  }
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? (raw === 0 ? 0 : raw) : null;
  }
  if (typeof raw !== 'string') {
    return null;
  }

  let s = raw.replace(UNICODE_SPACES_RE, ' ').replace(/\u2212/g, '-').trim();
  if (!s) return null;

  let isNegative = false;
  let hasSign = false;

  // Strip surrounding accounting parentheses, allowing currency symbol/sign outside or inside:
  // e.g. "(1,200.50)", "($1,200.50)", "$(1,200.50)"
  if (s.startsWith('(') && s.endsWith(')')) {
    isNegative = true;
    hasSign = true;
    s = s.slice(1, -1).trim();
  } else {
    const parenWrapped = s.match(/^([^0-9(]*)\(([^()]+)\)([^0-9)]*)$/);
    if (parenWrapped && (parenWrapped[1].trim() || parenWrapped[3].trim())) {
      const prefix = parenWrapped[1].replace(CURRENCY_SYMBOL_RE, '').replace(LEADING_CURRENCY_CODE_RE, '').trim();
      const suffix = parenWrapped[3].replace(CURRENCY_SYMBOL_RE, '').replace(TRAILING_CURRENCY_CODE_RE, '').trim();
      if (!prefix && !suffix) {
        isNegative = true;
        hasSign = true;
        s = parenWrapped[2].trim();
      }
    }
  }

  // Strip leading sign before currency symbol (e.g. "-$1,200.50" or "+€50")
  if (!hasSign && (s.startsWith('-') || s.startsWith('+'))) {
    isNegative = s.startsWith('-');
    hasSign = true;
    s = s.slice(1).trim();
  }

  // Strip currency codes and symbols from prefix/suffix.
  s = s.replace(CURRENCY_SYMBOL_RE, ' ').trim();
  s = s.replace(LEADING_CURRENCY_CODE_RE, '').trim();
  s = s.replace(TRAILING_CURRENCY_CODE_RE, '').trim();

  // Strip sign after currency symbol (e.g. "$-1,200.50") only if no sign was already seen.
  if (s.startsWith('-') || s.startsWith('+')) {
    if (hasSign) return null;
    isNegative = s.startsWith('-');
    hasSign = true;
    s = s.slice(1).trim();
  }

  // Reject trailing sign ambiguity like "100-" unless no prior sign? Treat trailing '-' as invalid for safety.
  if (!s) return null;

  const magnitude = parseFormattedMagnitude(s, format);
  if (magnitude === null || !Number.isFinite(magnitude)) {
    return null;
  }

  const signed = isNegative ? -magnitude : magnitude;
  return signed === 0 ? 0 : signed;
}
