import type { ScreeningListMeta } from '../types.ts';

/**
 * FATF High-Risk Jurisdictions subject to a Call for Action ("black list"),
 * snapshot following the 28–30 October 2026 FATF Plenary (dated Dec 2026).
 */
export const FATF_CALL_FOR_ACTION: readonly string[] = [
  'KP', // Democratic People's Republic of Korea (DPRK)
  'IR', // Iran
  'MM', // Myanmar
];

/**
 * FATF Jurisdictions under Increased Monitoring ("grey list"),
 * snapshot following the 28–30 October 2026 FATF Plenary (dated Dec 2026).
 */
export const FATF_INCREASED_MONITORING: readonly string[] = [
  'AO', // Angola
  'BO', // Bolivia
  'BA', // Bosnia and Herzegovina
  'CM', // Cameroon
  'HT', // Haiti
  'IQ', // Iraq
  'KE', // Kenya
  'KW', // Kuwait
  'LA', // Lao PDR
  'LB', // Lebanon
  'NP', // Nepal
  'PG', // Papua New Guinea
  'SS', // South Sudan
  'SY', // Syria
  'VE', // Venezuela
  'VN', // Vietnam
  'VG', // Virgin Islands (UK)
  'YE', // Yemen
];

const COUNTRY_NAME_ALIASES: readonly string[] = [
  // Call for Action ("black list")
  'north korea',
  'dprk',
  'korea, north',
  'democratic peoples republic of korea',
  "democratic people's republic of korea",
  'iran',
  'islamic republic of iran',
  'myanmar',
  'burma',
  // Increased Monitoring ("grey list")
  'angola',
  'bolivia',
  'bosnia and herzegovina',
  'bosnia',
  'cameroon',
  'haiti',
  'iraq',
  'kenya',
  'kuwait',
  'lao pdr',
  'laos',
  'lao',
  "lao people's democratic republic",
  'lebanon',
  'nepal',
  'papua new guinea',
  'south sudan',
  'syria',
  'syrian arab republic',
  'venezuela',
  'vietnam',
  'viet nam',
  'british virgin islands',
  'virgin islands (uk)',
  'uk virgin islands',
  'yemen',
];

/**
 * Normalized lookup set containing both uppercase ISO-2 codes (e.g. `'IR'`, `'KP'`)
 * and lowercase country names/aliases (e.g. `'iran'`, `'north korea'`, `'syria'`).
 * Consumers should check `HIGH_RISK_COUNTRIES.has(val.toUpperCase()) || HIGH_RISK_COUNTRIES.has(val.toLowerCase())`.
 */
export const HIGH_RISK_COUNTRIES: ReadonlySet<string> = new Set([
  ...FATF_CALL_FOR_ACTION,
  ...FATF_INCREASED_MONITORING,
  ...COUNTRY_NAME_ALIASES,
]);

export const HIGH_RISK_COUNTRIES_META: ScreeningListMeta = {
  name: 'FATF High-Risk & Monitored Jurisdictions',
  version: '2026.10.30',
  updatedAt: '2026-12-01',
  source: 'FATF Call-for-Action & Increased Monitoring Lists (Plenary 28–30 Oct 2026)',
  sha256: 'fatf-2026-10-30-plenary-snapshot',
  entriesCount: FATF_CALL_FOR_ACTION.length + FATF_INCREASED_MONITORING.length,
};
