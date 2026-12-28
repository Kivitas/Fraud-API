#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  autoDetectColumnMapping,
  escapeCsvCell,
  parseUploadedBuffer,
} from '../src/core/dataLayer.ts';
import {
  analyzeRawRecords,
  generateDemoLedger,
  getEffectiveRules,
} from '../src/core/engine.ts';
import {
  createEngineConfig,
  SUPPORTED_JURISDICTIONS,
} from '../src/core/schema.ts';
import type {
  AnalysisResult,
  EngineConfig,
  EntityAlert,
  JurisdictionId,
  RuleDefinition,
  SensitivityProfileId,
} from '../src/core/types.ts';
import { ENGINE_NAME, ENGINE_VERSION, LEGAL_DISCLAIMER } from '../src/core/version.ts';

export type CliMode = 'input' | 'demo' | 'benchmark' | 'help';

export interface CliOptions {
  mode: CliMode;
  inputPath?: string;
  seed: number;
  normalCount: number;
  jurisdiction: JurisdictionId;
  profile: SensitivityProfileId;
  enableIsolationForest: boolean;
  outputCsvPath?: string;
  outputJsonPath?: string;
  casePackAddress?: string;
  caseOutPath?: string;
}

export interface CliIo {
  writeStdout?: (text: string) => void;
  writeStderr?: (text: string) => void;
}

const VALID_PROFILES: ReadonlySet<string> = new Set([
  'CONSERVATIVE',
  'STANDARD',
  'AGGRESSIVE',
]);

const VALID_JURISDICTIONS: ReadonlySet<string> = new Set(SUPPORTED_JURISDICTIONS);

export function formatHelpText(): string {
  return [
    `${ENGINE_NAME} CLI v${ENGINE_VERSION}`,
    'Offline AML transaction monitoring, graph anomaly detection, and compliance scoring.',
    '',
    'Usage:',
    '  npm run cli -- [options]',
    '  tsx cli/fraud-sentinel.ts [options]',
    '',
    'Source Modes (pick one):',
    '  --input <path>             Read a .csv, .tsv, .txt, or .xlsx ledger from disk',
    '  --demo                     Run unlabelled synthetic demo ledger',
    '  --benchmark                Run labelled synthetic benchmark ledger',
    '',
    'Configuration Options:',
    '  --seed <int>               Deterministic PRNG seed (default: 42)',
    '  --normal-count <int>       Normal background rows for demo/benchmark (default: 120)',
    '  --jurisdiction <id>        US_FINCEN | EU_AMLD | UK_FCA | FATF_GLOBAL (default: US_FINCEN)',
    '  --profile <id>             CONSERVATIVE | STANDARD | AGGRESSIVE (default: STANDARD)',
    '  --no-if                    Disable Isolation Forest anomaly scoring',
    '',
    'Output Options:',
    '  --output-csv <path>        Write OWASP injection-safe scored transactions CSV',
    '  --output-json <path>       Write full JSON analysis (summary, alerts, evaluation)',
    '  --case-pack <address>      Emit deterministic entity JSON case pack (stdout or --case-out)',
    '  --case-out <path>          Write --case-pack JSON output to file instead of stdout',
    '  --help, -h                 Show this help message',
    '',
    LEGAL_DISCLAIMER,
  ].join('\n');
}

function requireArgValue(argv: readonly string[], index: number, flag: string): string {
  const value = argv[index + 1];
  if (value === undefined || value.startsWith('--')) {
    throw new Error(`Missing required value for ${flag}.`);
  }
  return value;
}

function parseStrictInt(raw: string, flag: string, minValue: number): number {
  if (!/^-?\d+$/.test(raw.trim())) {
    throw new Error(`Invalid integer for ${flag}: "${raw}".`);
  }
  const value = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(value) || value < minValue) {
    throw new Error(`Value for ${flag} must be an integer >= ${minValue}, got "${raw}".`);
  }
  return value;
}

export function parseCliArgs(argv: readonly string[]): CliOptions {
  const options: CliOptions = {
    mode: 'demo',
    seed: 42,
    normalCount: 120,
    jurisdiction: 'US_FINCEN',
    profile: 'STANDARD',
    enableIsolationForest: true,
  };

  let explicitMode: CliMode | null = null;

  const setMode = (next: CliMode) => {
    if (explicitMode && explicitMode !== next && next !== 'help') {
      throw new Error(
        `Conflicting mode flags: cannot combine --${explicitMode} with --${next}.`
      );
    }
    explicitMode = next;
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      options.mode = 'help';
      return options;
    } else if (arg === '--input') {
      setMode('input');
      options.inputPath = requireArgValue(argv, i, arg);
      i++;
    } else if (arg === '--demo') {
      setMode('demo');
    } else if (arg === '--benchmark') {
      setMode('benchmark');
    } else if (arg === '--seed') {
      options.seed = parseStrictInt(requireArgValue(argv, i, arg), arg, -2_147_483_648);
      i++;
    } else if (arg === '--normal-count') {
      options.normalCount = parseStrictInt(requireArgValue(argv, i, arg), arg, 0);
      i++;
    } else if (arg === '--jurisdiction') {
      const value = requireArgValue(argv, i, arg).toUpperCase();
      if (!VALID_JURISDICTIONS.has(value)) {
        throw new Error(
          `Invalid --jurisdiction "${value}". Expected one of: ${SUPPORTED_JURISDICTIONS.join(', ')}.`
        );
      }
      options.jurisdiction = value as JurisdictionId;
      i++;
    } else if (arg === '--profile') {
      const value = requireArgValue(argv, i, arg).toUpperCase();
      if (!VALID_PROFILES.has(value)) {
        throw new Error(
          `Invalid --profile "${value}". Expected one of: CONSERVATIVE, STANDARD, AGGRESSIVE.`
        );
      }
      options.profile = value as SensitivityProfileId;
      i++;
    } else if (arg === '--no-if') {
      options.enableIsolationForest = false;
    } else if (arg === '--output-csv') {
      options.outputCsvPath = requireArgValue(argv, i, arg);
      i++;
    } else if (arg === '--output-json') {
      options.outputJsonPath = requireArgValue(argv, i, arg);
      i++;
    } else if (arg === '--case-pack') {
      options.casePackAddress = requireArgValue(argv, i, arg);
      i++;
    } else if (arg === '--case-out') {
      options.caseOutPath = requireArgValue(argv, i, arg);
      i++;
    } else {
      throw new Error(`Unknown CLI argument: "${arg}". Run with --help for usage.`);
    }
  }

  options.mode = explicitMode ?? 'demo';
  if (options.caseOutPath && !options.casePackAddress) {
    throw new Error('--case-out requires --case-pack <address>.');
  }
  return options;
}

function toExactArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const out = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(out).set(bytes);
  return out;
}

function writeFileEnsuringDir(filePath: string, content: string): void {
  const resolved = resolve(filePath);
  mkdirSync(dirname(resolved), { recursive: true });
  writeFileSync(resolved, content, 'utf8');
}

function toCsvLine(values: readonly unknown[]): string {
  return values.map((v) => escapeCsvCell(v)).join(',');
}

export function buildScoredLedgerCsv(result: AnalysisResult): string {
  const headers = [
    'Tx ID',
    'Raw Row',
    'Timestamp UTC',
    'From',
    'To',
    'Amount',
    'Currency',
    'Amount USD',
    'Unpriced',
    'Channel',
    'Platform',
    'Country',
    'Score (0-100)',
    'Probability',
    'Risk Tier',
    'Primary Typology',
    'Triggered Rules',
    'IF Anomaly Score',
    'IF Flagged',
  ];

  const rows = result.transactions.map((st) => {
    const { tx } = st;
    return toCsvLine([
      tx.tx_id,
      tx.rawRowNumber,
      tx.isoDate,
      tx.from,
      tx.to,
      tx.amount,
      tx.currency,
      tx.amount_usd === null ? '' : Number(tx.amount_usd.toFixed(2)),
      tx.isUnpriced ? 'YES' : 'NO',
      tx.channel,
      tx.platform,
      tx.country,
      Number(st.score.toFixed(2)),
      Number(st.probability.toFixed(4)),
      st.riskLevel,
      st.primaryTypology,
      st.hits.map((h) => h.code).join('; '),
      Number(st.anomalyScore.toFixed(4)),
      st.isAnomalyFlagged ? 'YES' : 'NO',
    ]);
  });

  return [toCsvLine(headers), ...rows].join('\r\n');
}

export function buildCliCasePack(
  result: AnalysisResult,
  alert: EntityAlert,
  activeRules: readonly RuleDefinition[]
): Record<string, unknown> {
  const supportingTxs = alert.txIdxs
    .map((idx) => result.transactions[idx])
    .filter((st) => Boolean(st))
    .map((st) => ({
      tx_id: st.tx.tx_id,
      rawRowNumber: st.tx.rawRowNumber,
      isoDate: st.tx.isoDate,
      from: st.tx.from,
      to: st.tx.to,
      amount: st.tx.amount,
      currency: st.tx.currency,
      amount_usd: st.tx.amount_usd,
      isUnpriced: st.tx.isUnpriced,
      channel: st.tx.channel,
      platform: st.tx.platform,
      country: st.tx.country,
      score: Number(st.score.toFixed(4)),
      riskLevel: st.riskLevel,
      primaryTypology: st.primaryTypology,
      anomalyScore: Number(st.anomalyScore.toFixed(4)),
      hitCodes: st.hits.map((h) => h.code),
    }));

  return {
    schema: 'fraud-sentinel.case-pack.v1',
    generatedAtIso: result.summary.analyzedAtIso,
    disclaimer: LEGAL_DISCLAIMER,
    provenance: {
      engineName: ENGINE_NAME,
      engineVersion: ENGINE_VERSION,
      analyzedAtIso: result.summary.analyzedAtIso,
      inputSha256: result.summary.inputSha256 ?? null,
      jurisdiction: result.summary.config.jurisdiction,
      profile: result.summary.config.profile,
      seed: result.summary.config.seed,
      enableIsolationForest: result.summary.config.enableIsolationForest,
      thresholds: result.summary.thresholds,
      screeningLists: result.summary.listsMeta,
    },
    entity: {
      address: alert.address,
      riskLevel: alert.riskLevel,
      score: Number(alert.score.toFixed(4)),
      primaryTypology: alert.primaryTypology,
      typologies: alert.typologies,
      triggeredRules: alert.triggeredRules,
      isSanctionedHit: alert.isSanctionedHit,
      anomalyScore: Number(alert.anomalyScore.toFixed(4)),
      txCount: alert.txCount,
      flaggedTxCount: alert.flaggedTxCount,
      totalInUsd: Number(alert.totalInUsd.toFixed(2)),
      totalOutUsd: Number(alert.totalOutUsd.toFixed(2)),
      totalVolumeUsd: Number(alert.totalVolumeUsd.toFixed(2)),
      firstSeenIso: alert.firstSeenIso,
      lastSeenIso: alert.lastSeenIso,
      graphFeatures: alert.features,
    },
    disposition: {
      address: alert.address,
      status: 'OPEN',
      reviewer: '',
      notes: '',
      updatedAtIso: result.summary.analyzedAtIso,
    },
    ruleEvidence: alert.hits,
    activeRuleParameters: activeRules.filter((r) => alert.triggeredRules.includes(r.id)),
    supportingTransactions: supportingTxs,
  };
}

function padRight(value: string, width: number): string {
  return value.length >= width ? value.slice(0, width) : value + ' '.repeat(width - value.length);
}

function padLeft(value: string, width: number): string {
  return value.length >= width ? value : ' '.repeat(width - value.length) + value;
}

function fmtUsd(value: number): string {
  return `$${Math.round(value).toLocaleString('en-US')}`;
}

export function formatExecutiveSummary(result: AnalysisResult, sourceLabel: string): string {
  const { summary, quality, evaluation, entityAlerts } = result;
  const durationSec = summary.durationMs > 0 ? summary.durationMs / 1000 : 0.001;
  const rowsPerSec = Math.round(summary.totalTransactions / durationSec);
  const sha = summary.inputSha256 ?? 'synthetic-seeded (no input file)';

  const lines: string[] = [];
  const rule = '='.repeat(78);
  const subRule = '-'.repeat(78);

  lines.push(rule);
  lines.push(`${ENGINE_NAME} v${summary.engineVersion} — Compliance Screening Summary`);
  lines.push(rule);
  lines.push(`Source          : ${sourceLabel}`);
  lines.push(`SHA-256         : ${sha}`);
  lines.push(
    `Configuration   : ${summary.config.jurisdiction} | ${summary.config.profile} | IF=${summary.config.enableIsolationForest ? 'ON' : 'OFF'} | seed=${summary.config.seed}`
  );
  lines.push(
    `Duration        : ${summary.durationMs.toFixed(2)} ms (${rowsPerSec.toLocaleString('en-US')} rows/sec)`
  );
  lines.push(
    `Volume / Scope  : ${summary.totalTransactions.toLocaleString('en-US')} txs | ${summary.totalEntities.toLocaleString('en-US')} entities | ${fmtUsd(summary.totalVolumeUsd)}`
  );
  lines.push(
    `Data Quality    : ${quality.qualityScore}/100 (rejected=${quality.rejectedRowsCount}, unpriced=${quality.unpricedRowsCount}, anonEndpoints=${quality.syntheticAnonEndpoints}, dupTxIds=${quality.duplicateTxIds})`
  );

  lines.push('');
  lines.push('Tier Distribution');
  lines.push(subRule);
  lines.push(
    `${padRight('Tier', 12)} ${padLeft('Transactions', 14)} ${padLeft('Entities', 12)}`
  );
  for (const tier of ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'] as const) {
    lines.push(
      `${padRight(tier, 12)} ${padLeft(summary.txTierCounts[tier].toLocaleString('en-US'), 14)} ${padLeft(summary.entityTierCounts[tier].toLocaleString('en-US'), 12)}`
    );
  }

  const topTypologies = Object.entries(summary.typologyCounts)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 8);
  lines.push('');
  lines.push('Top Typologies (Transaction Primary)');
  lines.push(subRule);
  if (topTypologies.length === 0) {
    lines.push('  (none triggered)');
  } else {
    for (const [typology, count] of topTypologies) {
      lines.push(`  ${padRight(typology, 42)} ${padLeft(count.toLocaleString('en-US'), 10)}`);
    }
  }

  const topAlerts = entityAlerts.slice(0, 10);
  lines.push('');
  lines.push('Top 10 Entity Alerts');
  lines.push(subRule);
  lines.push(
    `${padRight('Address', 28)} ${padRight('Tier', 9)} ${padLeft('Score', 6)} ${padLeft('Vol USD', 13)}  Primary Typology`
  );
  for (const alert of topAlerts) {
    const addr =
      alert.address.length > 26
        ? `${alert.address.slice(0, 13)}…${alert.address.slice(-10)}`
        : alert.address;
    lines.push(
      `${padRight(addr, 28)} ${padRight(alert.riskLevel, 9)} ${padLeft(alert.score.toFixed(1), 6)} ${padLeft(fmtUsd(alert.totalVolumeUsd), 13)}  ${alert.primaryTypology}`
    );
  }

  lines.push('');
  lines.push('Ground-Truth Evaluation');
  lines.push(subRule);
  if (evaluation.available) {
    lines.push(
      `Threshold >= ${evaluation.thresholdScore} | TP=${evaluation.tp} FP=${evaluation.fp} FN=${evaluation.fn} TN=${evaluation.tn}`
    );
    lines.push(
      `PR-AUC=${evaluation.prAuc.toFixed(4)} | Precision=${(evaluation.precision * 100).toFixed(2)}% | Recall=${(evaluation.recall * 100).toFixed(2)}% | F1=${evaluation.f1.toFixed(4)} | FPR=${(evaluation.fpr * 100).toFixed(2)}%`
    );
    lines.push(
      `Recall@Top1%=${(evaluation.recallAtTop1Pct * 100).toFixed(2)}% | Recall@Top5%=${(evaluation.recallAtTop5Pct * 100).toFixed(2)}% | BTL Sample=${evaluation.btlSampleTxIdxs.length}`
    );
  } else {
    lines.push(`Unavailable: ${evaluation.reasonIfUnavailable ?? 'No ground-truth labels present.'}`);
  }

  if (summary.truncationWarnings.length > 0) {
    lines.push('');
    lines.push('Warnings');
    lines.push(subRule);
    for (const warning of summary.truncationWarnings) {
      lines.push(`  - ${warning}`);
    }
  }

  lines.push(rule);
  lines.push(LEGAL_DISCLAIMER);
  return lines.join('\n');
}

function findEntityAlert(result: AnalysisResult, queryAddress: string): EntityAlert | null {
  const target = queryAddress.trim().toLowerCase();
  if (!target) return null;
  return (
    result.entityAlerts.find((a) => a.address.toLowerCase() === target) ?? null
  );
}

export async function runCli(
  argv: readonly string[] = process.argv.slice(2),
  io: CliIo = {}
): Promise<number> {
  const writeStdout = io.writeStdout ?? ((s: string) => process.stdout.write(`${s}\n`));
  const writeStderr = io.writeStderr ?? ((s: string) => process.stderr.write(`${s}\n`));

  let options: CliOptions;
  try {
    options = parseCliArgs(argv);
  } catch (err) {
    writeStderr(`Error: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }

  if (options.mode === 'help') {
    writeStdout(formatHelpText());
    return 0;
  }

  const config: EngineConfig = createEngineConfig({
    jurisdiction: options.jurisdiction,
    profile: options.profile,
    enableIsolationForest: options.enableIsolationForest,
    seed: options.seed,
  });

  let rawRows: Record<string, unknown>[];
  let inputSha256: string | undefined;
  let sourceLabel: string;
  let mappingWarnings: string[] = [];

  try {
    if (options.mode === 'input') {
      if (!options.inputPath) {
        throw new Error('--input requires a file path.');
      }
      const resolvedPath = resolve(options.inputPath);
      const bytes = readFileSync(resolvedPath);
      inputSha256 = createHash('sha256').update(bytes).digest('hex');
      const fileName = basename(resolvedPath);
      const parsed = await parseUploadedBuffer(toExactArrayBuffer(bytes), fileName);
      rawRows = parsed.rows;
      mappingWarnings = parsed.warnings;
      sourceLabel = resolvedPath;
    } else if (options.mode === 'benchmark') {
      rawRows = generateDemoLedger({
        seed: options.seed,
        includeGroundTruthLabels: true,
        normalCount: options.normalCount,
      });
      sourceLabel = `Synthetic Benchmark Ledger (seed=${options.seed}, normalCount=${options.normalCount}, labelled)`;
    } else {
      rawRows = generateDemoLedger({
        seed: options.seed,
        includeGroundTruthLabels: false,
        normalCount: options.normalCount,
      });
      sourceLabel = `Synthetic Demo Ledger (seed=${options.seed}, normalCount=${options.normalCount}, unlabelled)`;
    }
  } catch (err) {
    writeStderr(`Error reading input: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }

  const headers = rawRows.length > 0 ? Object.keys(rawRows[0]) : [];
  const mapping = autoDetectColumnMapping(headers, rawRows.slice(0, 20));
  const result = analyzeRawRecords(rawRows, {
    mapping,
    config,
    inputSha256,
  });
  if (mappingWarnings.length > 0) {
    result.summary.truncationWarnings.unshift(...mappingWarnings);
  }

  try {
    if (options.outputCsvPath) {
      writeFileEnsuringDir(options.outputCsvPath, buildScoredLedgerCsv(result));
    }
    if (options.outputJsonPath) {
      const jsonPayload = {
        summary: result.summary,
        quality: result.quality,
        entityAlerts: result.entityAlerts,
        evaluation: result.evaluation,
      };
      writeFileEnsuringDir(options.outputJsonPath, JSON.stringify(jsonPayload, null, 2));
    }

    if (options.casePackAddress) {
      const alert = findEntityAlert(result, options.casePackAddress);
      if (!alert) {
        writeStderr(`Error: Entity address "${options.casePackAddress}" not found in analysis results.`);
        return 1;
      }
      const activeRules = getEffectiveRules(result.summary.config);
      const pack = buildCliCasePack(result, alert, activeRules);
      const packJson = JSON.stringify(pack, null, 2);
      if (options.caseOutPath) {
        writeFileEnsuringDir(options.caseOutPath, packJson);
        writeStdout(formatExecutiveSummary(result, sourceLabel));
      } else {
        writeStdout(packJson);
      }
      return 0;
    }
  } catch (err) {
    writeStderr(`Error writing output: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }

  writeStdout(formatExecutiveSummary(result, sourceLabel));
  return 0;
}

const isMainModule =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  Boolean(process.argv[1]) &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url;

if (isMainModule) {
  runCli().then(
    (code) => {
      process.exitCode = code;
    },
    (err) => {
      process.stderr.write(`Fatal error: ${err instanceof Error ? err.message : String(err)}\n`);
      process.exitCode = 1;
    }
  );
}
