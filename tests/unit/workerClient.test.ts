import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_ENGINE_CONFIG } from '../../src/core/schema.ts';
import type { WorkerRequest, WorkerResponse } from '../../src/workers/engine.worker.ts';
import { EngineWorkerClient } from '../../src/workers/workerClient.ts';

type Listener = (event: unknown) => void;

class MockWorker {
  static instances: MockWorker[] = [];
  static onPostMessage: ((worker: MockWorker, msg: WorkerRequest) => void) | null = null;

  terminated = false;
  posted: WorkerRequest[] = [];
  private listeners = new Map<string, Listener[]>();

  constructor(_url: URL | string, _options?: WorkerOptions) {
    MockWorker.instances.push(this);
  }

  addEventListener(type: string, listener: Listener): void {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, listener: Listener): void {
    const list = this.listeners.get(type);
    if (!list) return;
    this.listeners.set(
      type,
      list.filter((fn) => fn !== listener)
    );
  }

  postMessage(message: WorkerRequest, _transfer?: Transferable[]): void {
    this.posted.push(message);
    MockWorker.onPostMessage?.(this, message);
  }

  terminate(): void {
    this.terminated = true;
  }

  emitMessage(data: WorkerResponse): void {
    for (const fn of this.listeners.get('message') ?? []) {
      fn({ data });
    }
  }

  emitError(error: { message?: string; filename?: string; lineno?: number }): void {
    for (const fn of this.listeners.get('error') ?? []) {
      fn(error);
    }
  }

  emitMessageError(detail: unknown = {}): void {
    for (const fn of this.listeners.get('messageerror') ?? []) {
      fn(detail);
    }
  }
}

const originalWorkerDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'Worker');

function installMockWorker(): void {
  MockWorker.instances = [];
  MockWorker.onPostMessage = null;
  Object.defineProperty(globalThis, 'Worker', {
    configurable: true,
    writable: true,
    value: MockWorker,
  });
}

afterEach(() => {
  MockWorker.onPostMessage = null;
  MockWorker.instances = [];
  vi.restoreAllMocks();
  if (originalWorkerDescriptor) {
    Object.defineProperty(globalThis, 'Worker', originalWorkerDescriptor);
  } else {
    Reflect.deleteProperty(globalThis, 'Worker');
  }
});

describe('EngineWorkerClient recovery', () => {
  it('falls back transparently on boot-time worker error and disables future workers', async () => {
    installMockWorker();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    MockWorker.onPostMessage = (worker) => {
      queueMicrotask(() => {
        worker.emitError({
          message: 'Failed to load worker module',
          filename: 'engine.worker.js',
          lineno: 1,
        });
      });
    };

    const client = new EngineWorkerClient();
    const result = await client.loadDemo({
      seed: 42,
      includeGroundTruthLabels: true,
      normalCount: 12,
      config: DEFAULT_ENGINE_CONFIG,
    });

    expect(MockWorker.instances).toHaveLength(1);
    expect(MockWorker.instances[0].terminated).toBe(true);
    expect(warnSpy).toHaveBeenCalledOnce();
    expect(result.entityAlerts.length).toBeGreaterThan(0);
    expect(result.evaluation).toBeDefined();

    // Subsequent calls bypass Worker creation once disabled after boot failure
    const second = await client.loadDemo({
      seed: 42,
      includeGroundTruthLabels: false,
      normalCount: 8,
      config: DEFAULT_ENGINE_CONFIG,
    });
    expect(MockWorker.instances).toHaveLength(1);
    expect(second.entityAlerts.length).toBeGreaterThan(0);
  });

  it('terminates and resets the worker on runtime error and spawns a fresh worker on retry', async () => {
    installMockWorker();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    let callCount = 0;
    MockWorker.onPostMessage = (worker, msg) => {
      callCount += 1;
      if (callCount === 1) {
        queueMicrotask(() => {
          worker.emitMessage({
            id: msg.id,
            type: 'PROGRESS',
            event: { phase: 'PARSING', percent: 10, message: 'Started' },
          });
          worker.emitError({
            message: 'Out of memory',
            filename: 'engine.worker.js',
            lineno: 42,
          });
        });
      } else {
        queueMicrotask(() => {
          worker.emitMessage({
            id: msg.id,
            type: 'CLEARED',
          });
        });
      }
    };

    const client = new EngineWorkerClient();
    await expect(
      client.loadDemo({
        seed: 42,
        includeGroundTruthLabels: false,
        config: DEFAULT_ENGINE_CONFIG,
      })
    ).rejects.toThrow('Web Worker error: Out of memory (engine.worker.js:42)');

    expect(MockWorker.instances).toHaveLength(1);
    expect(MockWorker.instances[0].terminated).toBe(true);
    expect(errorSpy).toHaveBeenCalledOnce();

    // Next request spawns a fresh worker instance instead of reusing the crashed one
    await expect(
      client.runAnalysis(
        { fields: {}, numberFormat: 'AUTO', defaultCurrency: 'USD' },
        DEFAULT_ENGINE_CONFIG
      )
    ).resolves.toBeUndefined();
    expect(MockWorker.instances).toHaveLength(2);
    expect(MockWorker.instances[1].terminated).toBe(false);
  });

  it('terminates and resets the worker on messageerror and rejects pending calls', async () => {
    installMockWorker();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    MockWorker.onPostMessage = (worker) => {
      queueMicrotask(() => {
        worker.emitMessageError({ reason: 'corrupt clone' });
      });
    };

    const client = new EngineWorkerClient();
    await expect(
      client.loadDemo({
        seed: 42,
        includeGroundTruthLabels: false,
        config: DEFAULT_ENGINE_CONFIG,
      })
    ).rejects.toThrow('Web Worker message deserialization failed.');

    expect(MockWorker.instances).toHaveLength(1);
    expect(MockWorker.instances[0].terminated).toBe(true);
    expect(errorSpy).toHaveBeenCalledOnce();
  });
});
