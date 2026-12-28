/// <reference lib="webworker" />

import {
  autoDetectColumnMapping,
  normalizeRecords,
  parseUploadedBuffer,
} from '../core/dataLayer.ts';
import {
  analyzeNormalizedLedger,
  analyzeRawRecords,
  generateDemoLedger,
} from '../core/engine.ts';
import type {
  AnalysisResult,
  ColumnMapping,
  EngineConfig,
  ScanProgressEvent,
} from '../core/types.ts';

export interface ParsePreviewPayload {
  headers: string[];
  sampleRows: Record<string, unknown>[];
  suggestedMapping: ColumnMapping;
  totalRawRows: number;
  inputSha256: string;
  warnings: string[];
  truncated: boolean;
}

export type WorkerRequest =
  | { id: number; type: 'PARSE_PREVIEW'; buffer: ArrayBuffer; fileName: string }
  | {
      id: number;
      type: 'LOAD_DEMO';
      seed: number;
      includeGroundTruthLabels: boolean;
      normalCount?: number;
      config: EngineConfig;
    }
  | {
      id: number;
      type: 'RUN_ANALYSIS';
      mapping: ColumnMapping;
      config: EngineConfig;
    }
  | {
      id: number;
      type: 'RERUN_ANALYSIS';
      config: EngineConfig;
      mapping?: ColumnMapping;
    }
  | { id: number; type: 'CLEAR_STAGED' };

export type WorkerResponse =
  | { id: number; type: 'PROGRESS'; event: ScanProgressEvent }
  | { id: number; type: 'PARSE_PREVIEW_RESULT'; data: ParsePreviewPayload }
  | { id: number; type: 'ANALYSIS_RESULT'; data: AnalysisResult }
  | { id: number; type: 'CLEARED' }
  | { id: number; type: 'ERROR'; message: string };

let stagedRows: Record<string, unknown>[] | null = null;
let stagedHeaders: string[] = [];
let stagedMapping: ColumnMapping | undefined;
let stagedSha256: string | undefined;
let stagedWarnings: string[] = [];

async function computeSha256Hex(buffer: ArrayBuffer): Promise<string> {
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const digest = await crypto.subtle.digest('SHA-256', buffer);
    const bytes = new Uint8Array(digest);
    let hex = '';
    for (let i = 0; i < bytes.length; i++) {
      hex += bytes[i].toString(16).padStart(2, '0');
    }
    return hex;
  }
  return 'unavailable-no-webcrypto';
}

function appendWarnings(result: AnalysisResult, extraWarnings: string[]): AnalysisResult {
  if (extraWarnings.length === 0) return result;
  return {
    ...result,
    summary: {
      ...result.summary,
      truncationWarnings: [...extraWarnings, ...result.summary.truncationWarnings],
    },
  };
}

function post(msg: WorkerResponse): void {
  self.postMessage(msg);
}

self.addEventListener('message', async (event: MessageEvent<WorkerRequest>) => {
  const req = event.data;
  const emitProgress = (ev: ScanProgressEvent) => {
    post({ id: req.id, type: 'PROGRESS', event: ev });
  };

  try {
    if (req.type === 'CLEAR_STAGED') {
      stagedRows = null;
      stagedHeaders = [];
      stagedMapping = undefined;
      stagedSha256 = undefined;
      stagedWarnings = [];
      post({ id: req.id, type: 'CLEARED' });
      return;
    }

    if (req.type === 'PARSE_PREVIEW') {
      emitProgress({
        phase: 'PARSING',
        percent: 15,
        message: 'Computing SHA-256 integrity digest…',
      });
      const inputSha256 = await computeSha256Hex(req.buffer);

      emitProgress({
        phase: 'PARSING',
        percent: 45,
        message: `Parsing ${req.fileName} locally…`,
      });
      const parsed = await parseUploadedBuffer(req.buffer, req.fileName);

      emitProgress({
        phase: 'PARSING',
        percent: 85,
        message: 'Detecting schema and column mapping…',
      });
      const sampleRows = parsed.rows.slice(0, 20);
      const suggestedMapping = autoDetectColumnMapping(parsed.headers, sampleRows);

      stagedRows = parsed.rows;
      stagedHeaders = parsed.headers;
      stagedMapping = suggestedMapping;
      stagedSha256 = inputSha256;
      stagedWarnings = parsed.warnings;

      post({
        id: req.id,
        type: 'PARSE_PREVIEW_RESULT',
        data: {
          headers: parsed.headers,
          sampleRows,
          suggestedMapping,
          totalRawRows: parsed.rows.length,
          inputSha256,
          warnings: parsed.warnings,
          truncated: parsed.truncated,
        },
      });
      return;
    }

    if (req.type === 'LOAD_DEMO') {
      emitProgress({
        phase: 'PARSING',
        percent: 10,
        message: req.includeGroundTruthLabels
          ? 'Generating labelled synthetic benchmark ledger…'
          : 'Generating unlabelled synthetic demo ledger…',
      });
      const rows = generateDemoLedger({
        seed: req.seed,
        includeGroundTruthLabels: req.includeGroundTruthLabels,
        normalCount: req.normalCount,
      });

      const headers = rows.length > 0 ? Object.keys(rows[0]) : [];
      const mapping = autoDetectColumnMapping(headers, rows.slice(0, 20));
      stagedRows = rows;
      stagedHeaders = headers;
      stagedMapping = mapping;
      stagedSha256 = undefined;
      stagedWarnings = [];

      const result = analyzeRawRecords(rows, {
        mapping,
        config: req.config,
        onProgress: emitProgress,
      });

      post({ id: req.id, type: 'ANALYSIS_RESULT', data: result });
      return;
    }

    if (req.type === 'RUN_ANALYSIS') {
      if (!stagedRows) {
        throw new Error('No ledger rows are staged in worker memory. Please upload the file again.');
      }
      stagedMapping = req.mapping;

      emitProgress({
        phase: 'NORMALISING',
        percent: 10,
        message: `Normalising ${stagedRows.length.toLocaleString()} raw rows…`,
      });
      const normalized = normalizeRecords(stagedRows, req.mapping, req.config.fxRates);
      const result = appendWarnings(
        analyzeNormalizedLedger(normalized, req.config, emitProgress, stagedSha256),
        stagedWarnings
      );

      post({ id: req.id, type: 'ANALYSIS_RESULT', data: result });
      return;
    }

    if (req.type === 'RERUN_ANALYSIS') {
      if (!stagedRows) {
        throw new Error(
          'Source ledger rows are not loaded in memory. Upload the ledger or load a sample dataset to re-run with new rules.'
        );
      }
      const mapping =
        req.mapping ??
        stagedMapping ??
        autoDetectColumnMapping(stagedHeaders, stagedRows.slice(0, 20));
      stagedMapping = mapping;

      emitProgress({
        phase: 'NORMALISING',
        percent: 10,
        message: `Re-running analysis across ${stagedRows.length.toLocaleString()} rows…`,
      });
      const normalized = normalizeRecords(stagedRows, mapping, req.config.fxRates);
      const result = appendWarnings(
        analyzeNormalizedLedger(normalized, req.config, emitProgress, stagedSha256),
        stagedWarnings
      );
      post({ id: req.id, type: 'ANALYSIS_RESULT', data: result });
      return;
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    post({ id: req.id, type: 'ERROR', message });
  }
});
