import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  buildScoredLedgerCsv,
  formatHelpText,
  parseCliArgs,
  runCli,
} from '../../cli/fraud-sentinel.ts';
import { analyzeRawRecords, generateDemoLedger } from '../../src/core/engine.ts';

let tempDir = '';

beforeAll(() => {
  tempDir = mkdtempSync(join(tmpdir(), 'fraud-sentinel-cli-'));
});

afterAll(() => {
  if (tempDir) {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

describe('Fraud Sentinel Node CLI', () => {
  it('parses CLI flags accurately and rejects invalid combinations', () => {
    const parsed = parseCliArgs([
      '--benchmark',
      '--seed',
      '99',
      '--normal-count',
      '250',
      '--jurisdiction',
      'EU_AMLD',
      '--profile',
      'AGGRESSIVE',
      '--no-if',
    ]);
    expect(parsed).toMatchObject({
      mode: 'benchmark',
      seed: 99,
      normalCount: 250,
      jurisdiction: 'EU_AMLD',
      profile: 'AGGRESSIVE',
      enableIsolationForest: false,
    });

    expect(() => parseCliArgs(['--demo', '--benchmark'])).toThrow(/Conflicting mode/i);
    expect(() => parseCliArgs(['--jurisdiction', 'MARS'])).toThrow(/Invalid --jurisdiction/i);
    expect(() => parseCliArgs(['--profile', 'EXTREME'])).toThrow(/Invalid --profile/i);
    expect(() => parseCliArgs(['--case-out', 'out.json'])).toThrow(/requires --case-pack/i);
    expect(() => parseCliArgs(['--unknown-flag'])).toThrow(/Unknown CLI argument/i);
    expect(formatHelpText()).toContain('--benchmark');
  });

  it('runs --help and --demo cleanly', async () => {
    const helpOut: string[] = [];
    const helpCode = await runCli(['--help'], { writeStdout: (s) => helpOut.push(s) });
    expect(helpCode).toBe(0);
    expect(helpOut.join('\n')).toContain('Usage:');

    const demoOut: string[] = [];
    const demoCode = await runCli(['--demo', '--seed', '42', '--normal-count', '50'], {
      writeStdout: (s) => demoOut.push(s),
    });
    expect(demoCode).toBe(0);
    const text = demoOut.join('\n');
    expect(text).toContain('Fraud Sentinel v');
    expect(text).toContain('Tier Distribution');
    expect(text).toContain('Top 10 Entity Alerts');
    expect(text).toContain('Unavailable:');
  });

  it('runs --benchmark with evaluation metrics printed to stdout', async () => {
    const out: string[] = [];
    const code = await runCli(
      ['--benchmark', '--normal-count', '120', '--jurisdiction', 'US_FINCEN', '--profile', 'STANDARD'],
      { writeStdout: (s) => out.push(s) }
    );
    expect(code).toBe(0);
    const text = out.join('\n');
    expect(text).toContain('PR-AUC=');
    expect(text).toContain('Precision=');
    expect(text).toContain('Recall=');
    expect(text).toContain('F1=');
  });

  it('processes CSV input with SHA-256 hash, OWASP-safe CSV export, JSON export, and entity case pack', async () => {
    const inputCsvPath = join(tempDir, 'input.csv');
    const outputCsvPath = join(tempDir, 'scored.csv');
    const outputJsonPath = join(tempDir, 'summary.json');
    const caseOutPath = join(tempDir, 'case.json');

    const csvContent = [
      'tx_id,timestamp,from,to,amount,currency,channel,platform,country',
      'TX-CLI-1,2026-12-10T10:00:00Z,0x098b716b8aaf21512996dc57eb0615e2383e2f96,0xrec0000000000000000000000000000000000001,12000,USD,transfer,"=cmd|\' /C calc\'!A0",US',
      'TX-CLI-2,2026-12-10T11:00:00Z,ACCT-A,ACCT-B,6000,USD,cash,Branch,US',
      'TX-CLI-3,2026-12-10T13:00:00Z,ACCT-A,ACCT-C,5500,USD,cash,Branch,US',
    ].join('\n');
    writeFileSync(inputCsvPath, csvContent, 'utf8');
    const expectedSha = createHash('sha256').update(readFileSync(inputCsvPath)).digest('hex');

    const out: string[] = [];
    const err: string[] = [];
    const code = await runCli(
      [
        '--input',
        inputCsvPath,
        '--output-csv',
        outputCsvPath,
        '--output-json',
        outputJsonPath,
        '--case-pack',
        '0x098B716B8AAF21512996DC57EB0615E2383E2F96',
        '--case-out',
        caseOutPath,
      ],
      {
        writeStdout: (s) => out.push(s),
        writeStderr: (s) => err.push(s),
      }
    );
    expect(err).toEqual([]);
    expect(code).toBe(0);
    expect(out.join('\n')).toContain(expectedSha);

    const scoredCsv = readFileSync(outputCsvPath, 'utf8');
    expect(scoredCsv).toContain("'=cmd|' /C calc'!A0");

    const jsonSummary = JSON.parse(readFileSync(outputJsonPath, 'utf8'));
    expect(jsonSummary.summary.inputSha256).toBe(expectedSha);
    expect(jsonSummary.summary.totalTransactions).toBe(3);
    expect(jsonSummary.entityAlerts.length).toBeGreaterThan(0);

    const casePack = JSON.parse(readFileSync(caseOutPath, 'utf8'));
    expect(casePack.schema).toBe('fraud-sentinel.case-pack.v1');
    expect(casePack.entity.isSanctionedHit).toBe(true);
    expect(casePack.provenance.inputSha256).toBe(expectedSha);

    // Also test stdout case-pack mode
    const stdoutPack: string[] = [];
    const packCode = await runCli(
      ['--input', inputCsvPath, '--case-pack', 'ACCT-A'],
      { writeStdout: (s) => stdoutPack.push(s) }
    );
    expect(packCode).toBe(0);
    const parsedStdoutPack = JSON.parse(stdoutPack.join('\n'));
    expect(parsedStdoutPack.entity.address).toBe('ACCT-A');
  });

  it('returns non-zero exit code for missing input file or unknown case-pack entity', async () => {
    const err1: string[] = [];
    const c1 = await runCli(['--input', join(tempDir, 'missing.csv')], {
      writeStderr: (s) => err1.push(s),
    });
    expect(c1).toBe(1);
    expect(err1.join('\n')).toContain('Error');

    const err2: string[] = [];
    const c2 = await runCli(['--demo', '--normal-count', '10', '--case-pack', '0xnotfound'], {
      writeStderr: (s) => err2.push(s),
    });
    expect(c2).toBe(1);
    expect(err2.join('\n')).toContain('not found');
  });

  it('buildScoredLedgerCsv escapes formula payloads safely', () => {
    const rows = generateDemoLedger({ seed: 1, normalCount: 2 });
    rows[0].platform = '+SUM(1,2)';
    const res = analyzeRawRecords(rows, { config: { enableIsolationForest: false } });
    const csv = buildScoredLedgerCsv(res);
    expect(csv).toContain("'+SUM(1,2)");
  });
});
