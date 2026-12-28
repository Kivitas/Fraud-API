const MISSING_ADDRESS_SENTINELS: ReadonlySet<string> = new Set([
  '',
  'unknown',
  'null',
  'n/a',
  'na',
  'none',
  'nil',
  'undefined',
  '-',
  'anon',
  'anonymous',
]);

const EVM_HEX_ADDRESS_RE = /^0x[0-9a-fA-F]{6,}$/;

export function isSyntheticAnonAddress(address: string): boolean {
  return address.startsWith('anon:');
}

/**
 * Normalises a raw sender/recipient address or account identifier.
 * Lowercases `0x` hex addresses so mixed-case checksummed EVM addresses never split entities.
 * Replaces blank/placeholder values with a unique per-row synthetic ID so missing endpoints
 * never collapse into a giant false-positive `'unknown'` hub node.
 */
export function normalizeAddress(
  raw: unknown,
  fallbackSyntheticId: string
): { address: string; isSynthetic: boolean } {
  if (raw === null || raw === undefined) {
    return { address: fallbackSyntheticId, isSynthetic: true };
  }

  const trimmed = String(raw).trim();
  if (MISSING_ADDRESS_SENTINELS.has(trimmed.toLowerCase())) {
    return { address: fallbackSyntheticId, isSynthetic: true };
  }

  if (EVM_HEX_ADDRESS_RE.test(trimmed)) {
    return { address: trimmed.toLowerCase(), isSynthetic: false };
  }

  return { address: trimmed, isSynthetic: false };
}
