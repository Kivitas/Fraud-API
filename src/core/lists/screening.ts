import type {
  LabeledEntityEntry,
  SanctionedEntry,
  ScreeningListMeta,
} from '../types.ts';
import bridgesData from './bridges.json';
import { HIGH_RISK_COUNTRIES_META } from './highRiskCountries.ts';
import mixersData from './mixers.json';
import ofacData from './ofac-sdn-crypto.json';
import vaspsData from './vasps.json';

interface SanctionedJson {
  meta: ScreeningListMeta;
  entries: SanctionedEntry[];
}

interface LabeledJson {
  meta: ScreeningListMeta;
  entries: LabeledEntityEntry[];
}

const OFAC_LIST = ofacData as SanctionedJson;
const MIXERS_LIST = mixersData as LabeledJson;
const BRIDGES_LIST = bridgesData as LabeledJson;
const VASPS_LIST = vaspsData as LabeledJson;

function normalizeKey(value: string): string {
  const trimmed = value.trim();
  if (trimmed.toLowerCase().startsWith('0x')) {
    return trimmed.toLowerCase();
  }
  return trimmed;
}

const sanctionedExactMap = new Map<string, SanctionedEntry>();
for (const entry of OFAC_LIST.entries) {
  sanctionedExactMap.set(normalizeKey(entry.address), entry);
}

interface CompiledLabeledIndex {
  exactMap: Map<string, LabeledEntityEntry>;
  patterns: Array<{
    entry: LabeledEntityEntry;
    patternLower: string;
    wordBoundaryRe: RegExp | null;
  }>;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function compileLabeledIndex(entries: LabeledEntityEntry[]): CompiledLabeledIndex {
  const exactMap = new Map<string, LabeledEntityEntry>();
  const patterns: CompiledLabeledIndex['patterns'] = [];

  for (const entry of entries) {
    if (entry.matchType === 'exact') {
      exactMap.set(normalizeKey(entry.addressOrPattern), entry);
    } else {
      const patternLower = entry.addressOrPattern.trim().toLowerCase();
      // Short tokens (<= 4 chars like "hop", "wise", "okx") use word boundaries to prevent
      // substring false positives such as "shop" or "clockwise".
      const wordBoundaryRe =
        patternLower.length <= 4
          ? new RegExp(`(?:^|[^a-z0-9])${escapeRegExp(patternLower)}(?:[^a-z0-9]|$)`)
          : null;
      patterns.push({ entry, patternLower, wordBoundaryRe });
    }
  }

  return { exactMap, patterns };
}

const mixersIndex = compileLabeledIndex(MIXERS_LIST.entries);
const bridgesIndex = compileLabeledIndex(BRIDGES_LIST.entries);
const vaspsIndex = compileLabeledIndex(VASPS_LIST.entries);

function lookupLabeled(
  index: CompiledLabeledIndex,
  address: string,
  platform?: string
): LabeledEntityEntry | null {
  const cleanAddr = (address || '').trim();
  if (cleanAddr) {
    const exactHit = index.exactMap.get(normalizeKey(cleanAddr));
    if (exactHit) return exactHit;
  }

  const haystacks: string[] = [];
  if (cleanAddr) haystacks.push(cleanAddr.toLowerCase());
  const cleanPlatform = (platform || '').trim().toLowerCase();
  if (cleanPlatform) haystacks.push(cleanPlatform);

  if (haystacks.length === 0) return null;

  for (const item of index.patterns) {
    for (const h of haystacks) {
      if (item.wordBoundaryRe) {
        if (item.wordBoundaryRe.test(h)) return item.entry;
      } else if (h.includes(item.patternLower)) {
        return item.entry;
      }
    }
  }

  return null;
}

/**
 * Looks up an address against the bundled offline OFAC SDN crypto snapshot.
 * EVM `0x...` addresses are matched case-insensitively; non-EVM addresses (e.g. BTC) are exact.
 */
export function lookupSanctionedAddress(address: string): SanctionedEntry | null {
  if (!address || typeof address !== 'string') return null;
  return sanctionedExactMap.get(normalizeKey(address)) ?? null;
}

/**
 * Looks up an address or platform label against known mixer/CoinJoin indicators.
 * Note: OFAC delisted Tornado Cash immutable smart contracts on 2025-03-21, so mixer matches
 * represent FATF obfuscation risk (`R03`) rather than automatic sanctions hits (`R01`).
 */
export function lookupMixer(address: string, platform?: string): LabeledEntityEntry | null {
  return lookupLabeled(mixersIndex, address, platform);
}

/**
 * Looks up an address or platform label against known cross-chain bridges.
 */
export function lookupBridge(address: string, platform?: string): LabeledEntityEntry | null {
  return lookupLabeled(bridgesIndex, address, platform);
}

/**
 * Looks up an address or platform label against known VASPs and regulated fintech platforms.
 */
export function lookupVasp(address: string, platform?: string): LabeledEntityEntry | null {
  return lookupLabeled(vaspsIndex, address, platform);
}

/**
 * Returns version, snapshot date, source attribution, entry count, and SHA-256 digest
 * for every bundled offline screening list.
 */
export function getScreeningListsMeta(): Record<string, ScreeningListMeta> {
  return {
    ofacSdnCrypto: { ...OFAC_LIST.meta },
    mixers: { ...MIXERS_LIST.meta },
    bridges: { ...BRIDGES_LIST.meta },
    vasps: { ...VASPS_LIST.meta },
    highRiskCountries: { ...HIGH_RISK_COUNTRIES_META },
  };
}
