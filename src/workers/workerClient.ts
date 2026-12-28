import type {
  AnalysisResult,
  ColumnMapping,
  EngineConfig,
  ScanProgressEvent,
} from '../core/types.ts';
import type {
  ParsePreviewPayload,
  WorkerRequest,
  WorkerResponse,
} from './engine.worker.ts';

export type { ParsePreviewPayload };

interface PendingCall {
  resolve: (value: unknown) => void;
  reject: (reason?: unknown) => void;
  onProgress?: (ev: ScanProgressEvent) => void;
}

async function fallbackSha256(buffer: ArrayBuffer): Promise<string> {
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const digest = await crypto.subtle.digest('SHA-256', buffer);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  return 'unavailable-no-webcrypto';
}

async function loadFallbackCore() {
  const [dataLayer, engine] = await Promise.all([
    import('../core/dataLayer.ts'),
    import('../core/engine.ts'),
  ]);
  return { dataLayer, engine };
}

class WorkerBootError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WorkerBootError';
  }
}

export class EngineWorkerClient {
  private worker: Worker | null = null;
  private workerReady = false;
  private workerDisabled = false;
  private nextId = 1;
  private pending = new Map<number, PendingCall>();

  // Fallback memory staging for environments where Worker is undefined or fails to boot
  private fallbackRows: Record<string, unknown>[] | null = null;
  private fallbackMapping: ColumnMapping | undefined;
  private fallbackSha256: string | undefined;
  private fallbackWarnings: string[] = [];

  private hasWorkerSupport(): boolean {
    return typeof Worker !== 'undefined' && !this.workerDisabled;
  }

  private resetWorker(): void {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    this.workerReady = false;
  }

  private getWorker(): Worker {
    if (!this.worker) {
      let worker: Worker;
      try {
        worker = new Worker(new URL('./engine.worker.ts', import.meta.url), {
          type: 'module',
        });
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        const message = `Web Worker initialization failed: ${detail}`;
        console.warn('[worker] Falling back to in-process execution:', err);
        this.workerDisabled = true;
        throw new WorkerBootError(message);
      }

      this.worker = worker;
      this.workerReady = false;

      worker.addEventListener('message', (event: MessageEvent<WorkerResponse>) => {
        this.workerReady = true;
        const msg = event.data;
        const entry = this.pending.get(msg.id);
        if (!entry) return;

        if (msg.type === 'PROGRESS') {
          entry.onProgress?.(msg.event);
          return;
        }

        this.pending.delete(msg.id);
        if (msg.type === 'ERROR') {
          entry.reject(new Error(msg.message));
        } else if (msg.type === 'PARSE_PREVIEW_RESULT') {
          entry.resolve(msg.data);
        } else if (msg.type === 'ANALYSIS_RESULT') {
          entry.resolve(msg.data);
        } else {
          entry.resolve(undefined);
        }
      });

      worker.addEventListener('error', (err) => {
        const isBootFailure = !this.workerReady;
        const message = `Web Worker error: ${err.message || 'failed to load or crashed'}${err.filename ? ` (${err.filename}:${err.lineno})` : ''}`;
        if (isBootFailure) {
          console.warn('[worker] Boot failure; falling back to in-process execution:', message, err);
        } else {
          console.error('[worker]', message, err);
        }
        this.resetWorker();
        if (isBootFailure) {
          this.workerDisabled = true;
        }
        const pendingEntries = Array.from(this.pending.values());
        this.pending.clear();
        for (const entry of pendingEntries) {
          entry.reject(isBootFailure ? new WorkerBootError(message) : new Error(message));
        }
      });

      worker.addEventListener('messageerror', (err) => {
        console.error('[worker] Message deserialization error:', err);
        this.resetWorker();
        const pendingEntries = Array.from(this.pending.values());
        this.pending.clear();
        for (const entry of pendingEntries) {
          entry.reject(new Error('Web Worker message deserialization failed.'));
        }
      });
    }
    return this.worker;
  }

  private send<T>(
    req: WorkerRequest,
    transfer: Transferable[] = [],
    onProgress?: (ev: ScanProgressEvent) => void
  ): Promise<T> {
    const worker = this.getWorker();
    return new Promise<T>((resolve, reject) => {
      this.pending.set(req.id, {
        resolve: resolve as (value: unknown) => void,
        reject,
        onProgress,
      });
      worker.postMessage(req, transfer);
    });
  }

  private async parsePreviewFallback(
    buffer: ArrayBuffer,
    fileName: string,
    onProgress?: (ev: ScanProgressEvent) => void
  ): Promise<ParsePreviewPayload> {
    const { dataLayer } = await loadFallbackCore();
    onProgress?.({ phase: 'PARSING', percent: 25, message: 'Hashing input file…' });
    const inputSha256 = await fallbackSha256(buffer);
    onProgress?.({ phase: 'PARSING', percent: 60, message: `Parsing ${fileName}…` });
    const parsed = await dataLayer.parseUploadedBuffer(buffer, fileName);
    const sampleRows = parsed.rows.slice(0, 20);
    const suggestedMapping = dataLayer.autoDetectColumnMapping(parsed.headers, sampleRows);
    this.fallbackRows = parsed.rows;
    this.fallbackMapping = suggestedMapping;
    this.fallbackSha256 = inputSha256;
    this.fallbackWarnings = parsed.warnings;
    return {
      headers: parsed.headers,
      sampleRows,
      suggestedMapping,
      totalRawRows: parsed.rows.length,
      inputSha256,
      warnings: parsed.warnings,
      truncated: parsed.truncated,
    };
  }

  private async loadDemoFallback(
    options: {
      seed: number;
      includeGroundTruthLabels: boolean;
      normalCount?: number;
      config: EngineConfig;
    },
    onProgress?: (ev: ScanProgressEvent) => void
  ): Promise<AnalysisResult> {
    const { dataLayer, engine } = await loadFallbackCore();
    const rows = engine.generateDemoLedger({
      seed: options.seed,
      includeGroundTruthLabels: options.includeGroundTruthLabels,
      normalCount: options.normalCount,
    });
    const headers = rows.length > 0 ? Object.keys(rows[0]) : [];
    const mapping = dataLayer.autoDetectColumnMapping(headers, rows.slice(0, 20));
    this.fallbackRows = rows;
    this.fallbackMapping = mapping;
    this.fallbackSha256 = undefined;
    this.fallbackWarnings = [];
    return engine.analyzeRawRecords(rows, {
      mapping,
      config: options.config,
      onProgress,
    });
  }

  private async runAnalysisFallback(
    mapping: ColumnMapping,
    config: EngineConfig,
    onProgress?: (ev: ScanProgressEvent) => void
  ): Promise<AnalysisResult> {
    if (!this.fallbackRows) {
      throw new Error('No ledger rows are staged in memory.');
    }
    const { dataLayer, engine } = await loadFallbackCore();
    this.fallbackMapping = mapping;
    const normalized = dataLayer.normalizeRecords(this.fallbackRows, mapping, config.fxRates);
    const result = engine.analyzeNormalizedLedger(
      normalized,
      config,
      onProgress,
      this.fallbackSha256
    );
    if (this.fallbackWarnings.length > 0) {
      result.summary.truncationWarnings.unshift(...this.fallbackWarnings);
    }
    return result;
  }

  private async rerunAnalysisFallback(
    config: EngineConfig,
    mapping?: ColumnMapping,
    onProgress?: (ev: ScanProgressEvent) => void
  ): Promise<AnalysisResult> {
    if (!this.fallbackRows) {
      throw new Error('Source ledger rows are not loaded in memory.');
    }
    const { dataLayer, engine } = await loadFallbackCore();
    const effectiveMapping = mapping ?? this.fallbackMapping;
    const normalized = dataLayer.normalizeRecords(
      this.fallbackRows,
      effectiveMapping,
      config.fxRates
    );
    const result = engine.analyzeNormalizedLedger(
      normalized,
      config,
      onProgress,
      this.fallbackSha256
    );
    if (this.fallbackWarnings.length > 0) {
      result.summary.truncationWarnings.unshift(...this.fallbackWarnings);
    }
    return result;
  }

  cancelScan(): void {
    this.resetWorker();
    const pendingEntries = Array.from(this.pending.values());
    this.pending.clear();
    for (const entry of pendingEntries) {
      entry.reject(new Error('SCAN_CANCELLED'));
    }
  }

  async clearStaged(): Promise<void> {
    this.fallbackRows = null;
    this.fallbackMapping = undefined;
    this.fallbackSha256 = undefined;
    this.fallbackWarnings = [];
    if (!this.hasWorkerSupport() || !this.worker) return;
    const id = this.nextId++;
    try {
      await this.send<void>({ id, type: 'CLEAR_STAGED' });
    } catch {
      // Ignore if worker was terminated concurrently
    }
  }

  async parsePreview(
    buffer: ArrayBuffer,
    fileName: string,
    onProgress?: (ev: ScanProgressEvent) => void
  ): Promise<ParsePreviewPayload> {
    if (!this.hasWorkerSupport()) {
      return this.parsePreviewFallback(buffer, fileName, onProgress);
    }

    const fallbackBuffer = !this.workerReady ? buffer.slice(0) : null;
    const id = this.nextId++;
    try {
      return await this.send<ParsePreviewPayload>(
        { id, type: 'PARSE_PREVIEW', buffer, fileName },
        [buffer],
        onProgress
      );
    } catch (err) {
      if (err instanceof WorkerBootError && fallbackBuffer) {
        return this.parsePreviewFallback(fallbackBuffer, fileName, onProgress);
      }
      throw err;
    }
  }

  async loadDemo(
    options: {
      seed: number;
      includeGroundTruthLabels: boolean;
      normalCount?: number;
      config: EngineConfig;
    },
    onProgress?: (ev: ScanProgressEvent) => void
  ): Promise<AnalysisResult> {
    if (!this.hasWorkerSupport()) {
      return this.loadDemoFallback(options, onProgress);
    }

    const id = this.nextId++;
    try {
      return await this.send<AnalysisResult>(
        {
          id,
          type: 'LOAD_DEMO',
          seed: options.seed,
          includeGroundTruthLabels: options.includeGroundTruthLabels,
          normalCount: options.normalCount,
          config: options.config,
        },
        [],
        onProgress
      );
    } catch (err) {
      if (err instanceof WorkerBootError) {
        return this.loadDemoFallback(options, onProgress);
      }
      throw err;
    }
  }

  async runAnalysis(
    mapping: ColumnMapping,
    config: EngineConfig,
    onProgress?: (ev: ScanProgressEvent) => void
  ): Promise<AnalysisResult> {
    if (!this.hasWorkerSupport()) {
      return this.runAnalysisFallback(mapping, config, onProgress);
    }

    const id = this.nextId++;
    try {
      return await this.send<AnalysisResult>(
        { id, type: 'RUN_ANALYSIS', mapping, config },
        [],
        onProgress
      );
    } catch (err) {
      if (err instanceof WorkerBootError) {
        return this.runAnalysisFallback(mapping, config, onProgress);
      }
      throw err;
    }
  }

  async rerunAnalysis(
    config: EngineConfig,
    mapping?: ColumnMapping,
    onProgress?: (ev: ScanProgressEvent) => void
  ): Promise<AnalysisResult> {
    if (!this.hasWorkerSupport()) {
      return this.rerunAnalysisFallback(config, mapping, onProgress);
    }

    const id = this.nextId++;
    try {
      return await this.send<AnalysisResult>(
        { id, type: 'RERUN_ANALYSIS', config, mapping },
        [],
        onProgress
      );
    } catch (err) {
      if (err instanceof WorkerBootError) {
        return this.rerunAnalysisFallback(config, mapping, onProgress);
      }
      throw err;
    }
  }
}

export const engineWorkerClient = new EngineWorkerClient();
