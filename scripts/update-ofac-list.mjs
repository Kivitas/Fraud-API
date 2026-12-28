#!/usr/bin/env node
/**
 * Fraud Sentinel — Screening List Integrity Verifier & OFAC SDN Updater
 *
 * Modes:
 *   --verify              Offline verification (zero network calls; run in CI).
 *                         Validates schema, uniqueness, entriesCount, and canonical
 *                         SHA-256 digests for all bundled JSON screening lists:
 *                         ofac-sdn-crypto.json, mixers.json, bridges.json, vasps.json.
 *   --fetch               Fetches official US Treasury OFAC SDN XML digital currency
 *                         addresses, updates src/core/lists/ofac-sdn-crypto.json,
 *                         and recomputes metadata & canonical SHA-256 digest.
 *
 * Optional flags for --fetch:
 *   --input <file>        Parse a local SDN.XML file instead of downloading.
 *   --url <url>           Override the OFAC SDN XML download URL.
 *   --no-demo-fixture     Do not preserve DEMO-SENTINEL-001 synthetic test fixture.
 *   --allow-small         Permit writing snapshots with fewer than 100 entries.
 *   --dry-run             Parse and report counts without modifying disk.
 *
 * Canonical SHA-256 specification (matches bundled list metadata):
 *   sha256(entries.map((e) => e.address ?? e.addressOrPattern).sort().join('\n'))
 *   encoded as UTF-8 using standard lexicographic (UTF-16 code unit) sort,
 *   with no trailing newline.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const LISTS_DIR = path.join(REPO_ROOT, 'src', 'core', 'lists');

const DEFAULT_OFAC_XML_URL =
  process.env.OFAC_SDN_XML_URL ||
  'https://sanctionslistservice.ofac.treas.gov/api/PublicationPreview/exports/SDN.XML';

const FALLBACK_OFAC_XML_URL = 'https://www.treasury.gov/ofac/downloads/sdn.xml';

const LIST_SPECS = [
  { file: 'ofac-sdn-crypto.json', kind: 'sanctioned' },
  { file: 'mixers.json', kind: 'labeled', expectedCategory: 'mixer' },
  { file: 'bridges.json', kind: 'labeled', expectedCategory: 'bridge' },
  { file: 'vasps.json', kind: 'labeled', expectedCategory: 'vasp' },
];

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DIGITAL_CURRENCY_PREFIX = 'digital currency address -';

/**
 * Computes the canonical SHA-256 hex digest over a list's entries.
 * Preserves case during sorting because non-EVM addresses (e.g. Base58Check BTC)
 * are case-sensitive.
 */
export function computeCanonicalListSha256(entries) {
  const keys = entries.map((entry) => {
    const val = entry.address !== undefined ? entry.address : entry.addressOrPattern;
    if (typeof val !== 'string') {
      throw new Error('Entry is missing string address / addressOrPattern field.');
    }
    return val;
  });
  const payload = [...keys].sort().join('\n');
  return crypto.createHash('sha256').update(payload, 'utf8').digest('hex');
}

function normalizeUniqueKey(raw) {
  const trimmed = raw.trim();
  return trimmed.toLowerCase().startsWith('0x') ? trimmed.toLowerCase() : trimmed;
}

function assertNonEmptyString(value, label, errors) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    errors.push(`${label} must be a non-empty string`);
    return false;
  }
  return true;
}

function validateListPayload(data, spec) {
  const errors = [];

  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return ['Root JSON value must be an object'];
  }

  const { meta, entries } = data;
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) {
    errors.push('Missing or invalid `meta` object');
  } else {
    assertNonEmptyString(meta.name, 'meta.name', errors);
    assertNonEmptyString(meta.version, 'meta.version', errors);
    assertNonEmptyString(meta.source, 'meta.source', errors);
    if (typeof meta.updatedAt !== 'string' || !ISO_DATE_RE.test(meta.updatedAt)) {
      errors.push(`meta.updatedAt must be YYYY-MM-DD (got ${JSON.stringify(meta.updatedAt)})`);
    }
    if (typeof meta.sha256 !== 'string' || !SHA256_HEX_RE.test(meta.sha256)) {
      errors.push(`meta.sha256 must be a 64-character lowercase hex digest (got ${JSON.stringify(meta.sha256)})`);
    }
    if (!Number.isInteger(meta.entriesCount) || meta.entriesCount < 0) {
      errors.push(`meta.entriesCount must be a non-negative integer (got ${JSON.stringify(meta.entriesCount)})`);
    }
  }

  if (!Array.isArray(entries)) {
    errors.push('Missing or invalid `entries` array');
    return errors;
  }

  if (meta && Number.isInteger(meta.entriesCount) && meta.entriesCount !== entries.length) {
    errors.push(
      `meta.entriesCount mismatch: metadata declares ${meta.entriesCount}, found ${entries.length}`
    );
  }

  const seenExact = new Set();
  const seenContains = new Set();

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const prefix = `entries[${i}]`;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      errors.push(`${prefix} must be an object`);
      continue;
    }

    if (spec.kind === 'sanctioned') {
      const hasAddr = assertNonEmptyString(entry.address, `${prefix}.address`, errors);
      assertNonEmptyString(entry.entityName, `${prefix}.entityName`, errors);
      assertNonEmptyString(entry.program, `${prefix}.program`, errors);
      assertNonEmptyString(entry.chain, `${prefix}.chain`, errors);
      assertNonEmptyString(entry.sourceId, `${prefix}.sourceId`, errors);

      if (hasAddr) {
        if (entry.address !== entry.address.trim()) {
          errors.push(`${prefix}.address has leading/trailing whitespace`);
        }
        const key = normalizeUniqueKey(entry.address);
        if (seenExact.has(key)) {
          errors.push(`${prefix}.address duplicate detected: ${entry.address}`);
        } else {
          seenExact.add(key);
        }
      }
    } else {
      const hasPattern = assertNonEmptyString(
        entry.addressOrPattern,
        `${prefix}.addressOrPattern`,
        errors
      );
      if (entry.matchType !== 'exact' && entry.matchType !== 'contains') {
        errors.push(`${prefix}.matchType must be "exact" or "contains" (got ${JSON.stringify(entry.matchType)})`);
      }
      assertNonEmptyString(entry.name, `${prefix}.name`, errors);
      if (entry.category !== spec.expectedCategory) {
        errors.push(
          `${prefix}.category must be "${spec.expectedCategory}" (got ${JSON.stringify(entry.category)})`
        );
      }

      if (hasPattern) {
        if (entry.addressOrPattern !== entry.addressOrPattern.trim()) {
          errors.push(`${prefix}.addressOrPattern has leading/trailing whitespace`);
        }
        if (entry.matchType === 'exact') {
          const key = normalizeUniqueKey(entry.addressOrPattern);
          if (seenExact.has(key)) {
            errors.push(`${prefix}.addressOrPattern duplicate exact entry: ${entry.addressOrPattern}`);
          } else {
            seenExact.add(key);
          }
        } else if (entry.matchType === 'contains') {
          const key = entry.addressOrPattern.trim().toLowerCase();
          if (seenContains.has(key)) {
            errors.push(`${prefix}.addressOrPattern duplicate contains pattern: ${entry.addressOrPattern}`);
          } else {
            seenContains.add(key);
          }
        }
      }
    }
  }

  if (errors.length === 0 && meta) {
    const actualSha = computeCanonicalListSha256(entries);
    if (actualSha !== meta.sha256) {
      errors.push(
        `SHA-256 mismatch: expected ${meta.sha256}, computed ${actualSha}`
      );
    }
  }

  return errors;
}

function verifyAllLists() {
  let hasFailure = false;

  for (const spec of LIST_SPECS) {
    const filePath = path.join(LISTS_DIR, spec.file);
    if (!fs.existsSync(filePath)) {
      console.error(`FAIL  ${spec.file}: file not found at ${filePath}`);
      hasFailure = true;
      continue;
    }

    let parsed;
    try {
      const raw = fs.readFileSync(filePath, 'utf8');
      parsed = JSON.parse(raw);
    } catch (err) {
      console.error(`FAIL  ${spec.file}: invalid JSON — ${err.message}`);
      hasFailure = true;
      continue;
    }

    const errors = validateListPayload(parsed, spec);
    if (errors.length > 0) {
      console.error(`FAIL  ${spec.file}:`);
      for (const e of errors) {
        console.error(`      - ${e}`);
      }
      hasFailure = true;
    } else {
      console.log(
        `PASS  ${spec.file} (${parsed.entries.length} entries, sha256=${parsed.meta.sha256.slice(0, 12)}…, updated=${parsed.meta.updatedAt})`
      );
    }
  }

  if (hasFailure) {
    console.error('\nScreening list integrity verification failed.');
    process.exit(1);
  }
  console.log('\nAll 4 screening lists passed schema, uniqueness, and SHA-256 verification.');
}

function decodeXmlEntities(input) {
  return input
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)));
}

function extractSingleTag(block, tagName) {
  const re = new RegExp(`<${tagName}>([\\s\\S]*?)</${tagName}>`, 'i');
  const match = block.match(re);
  return match ? decodeXmlEntities(match[1].trim()) : '';
}

function extractAllTags(block, tagName) {
  const re = new RegExp(`<${tagName}>([\\s\\S]*?)</${tagName}>`, 'gi');
  const values = [];
  let match;
  while ((match = re.exec(block)) !== null) {
    const val = decodeXmlEntities(match[1].trim());
    if (val) values.push(val);
  }
  return values;
}

/**
 * Extracts digital currency address entries from official OFAC SDN.XML text.
 * Supports both lowercase/uppercase tag casings and namespaced XML prefixes if absent.
 */
function parseOfacSdnXml(xmlText) {
  const publishDateRaw = extractSingleTag(xmlText, 'Publish_Date');
  const entryRe = /<sdnEntry>([\s\S]*?)<\/sdnEntry>/gi;
  const byAddressKey = new Map();
  let match;

  while ((match = entryRe.exec(xmlText)) !== null) {
    const block = match[1];
    const uid = extractSingleTag(block, 'uid');
    const firstName = extractSingleTag(block, 'firstName');
    const lastName = extractSingleTag(block, 'lastName');
    const entityName = [firstName, lastName].filter(Boolean).join(' ') || `SDN-${uid || 'UNKNOWN'}`;

    const programs = [...new Set(extractAllTags(block, 'program'))];
    const program = programs.join('; ') || 'OFAC-SDN';

    const idRe = /<id>([\s\S]*?)<\/id>/gi;
    let idMatch;
    while ((idMatch = idRe.exec(block)) !== null) {
      const idBlock = idMatch[1];
      const idType = extractSingleTag(idBlock, 'idType');
      if (!idType.toLowerCase().startsWith(DIGITAL_CURRENCY_PREFIX)) {
        continue;
      }
      const chain = idType.slice(DIGITAL_CURRENCY_PREFIX.length).trim().toUpperCase() || 'UNKNOWN';
      const rawAddress = extractSingleTag(idBlock, 'idNumber').trim();
      if (!rawAddress) continue;

      const normalizedAddress = rawAddress.toLowerCase().startsWith('0x')
        ? rawAddress.toLowerCase()
        : rawAddress;
      const key = normalizeUniqueKey(normalizedAddress);

      if (!byAddressKey.has(key)) {
        byAddressKey.set(key, {
          address: normalizedAddress,
          entityName,
          program,
          chain,
          sourceId: uid ? `OFAC-SDN-${uid}` : 'OFAC-SDN',
        });
      }
    }
  }

  let updatedAt = new Date().toISOString().slice(0, 10);
  const mmddyyyy = publishDateRaw.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (mmddyyyy) {
    updatedAt = `${mmddyyyy[3]}-${mmddyyyy[1]}-${mmddyyyy[2]}`;
  } else if (ISO_DATE_RE.test(publishDateRaw)) {
    updatedAt = publishDateRaw;
  }

  return {
    publishDate: updatedAt,
    entries: Array.from(byAddressKey.values()),
  };
}

async function fetchXmlFromUrl(url) {
  const response = await fetch(url, {
    headers: {
      'User-Agent': 'Fraud-Sentinel-OFAC-Updater/1.0 (+https://github.com/Kivitas/Fraud-API)',
      Accept: 'application/xml, text/xml;q=0.9, */*;q=0.1',
    },
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} ${response.statusText} from ${url}`);
  }
  const text = await response.text();
  if (!text.includes('<sdnEntry>')) {
    throw new Error(`Response from ${url} does not appear to be a valid OFAC SDN.XML document.`);
  }
  return text;
}

async function fetchAndUpdateOfacList(args) {
  const inputIdx = args.indexOf('--input');
  const urlIdx = args.indexOf('--url');
  const preserveDemoFixture =
    !args.includes('--no-demo-fixture') && process.env.PRESERVE_DEMO_FIXTURE !== 'false';
  const allowSmall = args.includes('--allow-small');
  const dryRun = args.includes('--dry-run');

  let xmlText;
  let sourceLabel;

  if (inputIdx !== -1) {
    const inputPath = args[inputIdx + 1];
    if (!inputPath) {
      throw new Error('--input requires a file path.');
    }
    xmlText = fs.readFileSync(path.resolve(inputPath), 'utf8');
    sourceLabel = `US Treasury OFAC SDN XML (${path.basename(inputPath)})`;
  } else {
    const primaryUrl = urlIdx !== -1 && args[urlIdx + 1] ? args[urlIdx + 1] : DEFAULT_OFAC_XML_URL;
    try {
      console.log(`Fetching OFAC SDN XML from ${primaryUrl} ...`);
      xmlText = await fetchXmlFromUrl(primaryUrl);
      sourceLabel = `US Treasury OFAC SDN Digital Currency Addresses (${primaryUrl})`;
    } catch (primaryErr) {
      if (urlIdx !== -1) throw primaryErr;
      console.warn(`Primary URL failed (${primaryErr.message}); retrying fallback ${FALLBACK_OFAC_XML_URL} ...`);
      xmlText = await fetchXmlFromUrl(FALLBACK_OFAC_XML_URL);
      sourceLabel = `US Treasury OFAC SDN Digital Currency Addresses (${FALLBACK_OFAC_XML_URL})`;
    }
  }

  const parsed = parseOfacSdnXml(xmlText);
  if (!allowSmall && parsed.entries.length < 100) {
    throw new Error(
      `Refusing to overwrite list: parsed only ${parsed.entries.length} entries (< 100 safety threshold). Pass --allow-small to override.`
    );
  }

  const outPath = path.join(LISTS_DIR, 'ofac-sdn-crypto.json');
  const merged = new Map();
  for (const entry of parsed.entries) {
    merged.set(normalizeUniqueKey(entry.address), entry);
  }

  if (preserveDemoFixture && fs.existsSync(outPath)) {
    const existing = JSON.parse(fs.readFileSync(outPath, 'utf8'));
    if (Array.isArray(existing.entries)) {
      for (const entry of existing.entries) {
        if (entry.sourceId === 'DEMO-SENTINEL-001' || entry.program === 'DEMO_TEST') {
          const key = normalizeUniqueKey(entry.address);
          if (!merged.has(key)) {
            merged.set(key, entry);
          }
        }
      }
    }
  }

  const sortedEntries = Array.from(merged.values()).sort(
    (a, b) =>
      a.entityName.localeCompare(b.entityName) ||
      a.chain.localeCompare(b.chain) ||
      a.address.localeCompare(b.address)
  );

  const sha256 = computeCanonicalListSha256(sortedEntries);
  const version = parsed.publishDate.replace(/-/g, '.');

  const payload = {
    meta: {
      name: 'OFAC SDN Crypto Snapshot',
      version,
      updatedAt: parsed.publishDate,
      source: sourceLabel,
      sha256,
      entriesCount: sortedEntries.length,
    },
    entries: sortedEntries,
  };

  const errors = validateListPayload(payload, LIST_SPECS[0]);
  if (errors.length > 0) {
    throw new Error(`Generated OFAC payload failed self-validation:\n- ${errors.join('\n- ')}`);
  }

  if (dryRun) {
    console.log(
      `DRY-RUN: parsed ${parsed.entries.length} OFAC addresses (${sortedEntries.length} total incl. fixture), publishDate=${parsed.publishDate}, sha256=${sha256}`
    );
    return;
  }

  fs.writeFileSync(outPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  console.log(
    `Updated ${path.relative(REPO_ROOT, outPath)}: ${sortedEntries.length} entries, publishDate=${parsed.publishDate}, sha256=${sha256}`
  );
}

async function main() {
  const args = process.argv.slice(2);
  const isVerify = args.includes('--verify');
  const isFetch = args.includes('--fetch');

  if (isVerify === isFetch) {
    console.error('Usage: node scripts/update-ofac-list.mjs <--verify | --fetch [options]>');
    process.exit(2);
  }

  if (isVerify) {
    verifyAllLists();
  } else {
    await fetchAndUpdateOfacList(args);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main().catch((err) => {
    console.error(`ERROR: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
