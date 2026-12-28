#!/usr/bin/env node
/**
 * Smoke-test the built production Web Worker bundle inside a strict vm sandbox
 * that exposes only standard DedicatedWorkerGlobalScope globals (no window,
 * document, process, Buffer, or Node global).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';

const ASSETS_DIR = join(process.cwd(), 'dist', 'assets');

let workerFile;
try {
  workerFile = readdirSync(ASSETS_DIR).find(
    (name) => name.startsWith('engine.worker-') && name.endsWith('.js')
  );
} catch (err) {
  console.error(`FAIL  Could not read ${ASSETS_DIR}: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}

if (!workerFile) {
  console.error(`FAIL  No built worker bundle matching engine.worker-*.js found in ${ASSETS_DIR}. Run "npm run build" first.`);
  process.exit(1);
}

const workerPath = join(ASSETS_DIR, workerFile);
const code = readFileSync(workerPath, 'utf8');

let messageHandler = null;
const progressEvents = [];
let analysisResult = null;
let workerError = null;

const sandbox = {
  addEventListener: (type, fn) => {
    if (type === 'message') {
      messageHandler = fn;
    }
  },
  postMessage: (msg) => {
    if (msg?.type === 'PROGRESS') {
      progressEvents.push(msg.event);
    } else if (msg?.type === 'ANALYSIS_RESULT') {
      analysisResult = msg.data;
    } else if (msg?.type === 'ERROR') {
      workerError = msg.message;
    }
  },
  console,
  URL,
  TextDecoder,
  TextEncoder,
  crypto: globalThis.crypto,
  performance: globalThis.performance,
  setTimeout,
  clearTimeout,
  Date,
  Math,
  JSON,
  Object,
  Array,
  Map,
  Set,
  Int32Array,
  Float64Array,
  Uint8Array,
  Uint32Array,
  ArrayBuffer,
  DataView,
  Promise,
  Error,
  TypeError,
  RangeError,
  RegExp,
  Number,
  String,
  Boolean,
  Symbol,
  Reflect,
  Proxy,
  WeakMap,
  WeakSet,
  Intl,
  isNaN,
  isFinite,
  parseFloat,
  parseInt,
  structuredClone,
};

sandbox.self = sandbox;
sandbox.globalThis = sandbox;

try {
  vm.runInNewContext('"use strict";\n' + code, sandbox, { filename: workerFile });
} catch (err) {
  console.error(`FAIL  Worker bundle ${workerFile} threw at load time:`);
  console.error(err instanceof Error ? err.stack || err.message : String(err));
  process.exit(1);
}

if (typeof messageHandler !== 'function') {
  console.error(`FAIL  Worker bundle ${workerFile} did not register a "message" listener.`);
  process.exit(1);
}

try {
  await messageHandler({
    data: {
      id: 1,
      type: 'LOAD_DEMO',
      seed: 42,
      includeGroundTruthLabels: true,
      config: {},
    },
  });
} catch (err) {
  console.error(`FAIL  Worker bundle ${workerFile} threw handling LOAD_DEMO:`);
  console.error(err instanceof Error ? err.stack || err.message : String(err));
  process.exit(1);
}

if (workerError) {
  console.error(`FAIL  Worker posted ERROR: ${workerError}`);
  process.exit(1);
}

const completed = progressEvents.some((ev) => ev?.phase === 'COMPLETE' && ev?.percent === 100);
if (!completed) {
  console.error(
    `FAIL  Worker did not emit COMPLETE (100%) progress event. Seen: ${JSON.stringify(progressEvents)}`
  );
  process.exit(1);
}

if (!analysisResult || !Array.isArray(analysisResult.entityAlerts) || analysisResult.entityAlerts.length === 0) {
  console.error('FAIL  Worker did not return a valid ANALYSIS_RESULT with non-empty entityAlerts.');
  process.exit(1);
}

if (!analysisResult.evaluation) {
  console.error('FAIL  Worker ANALYSIS_RESULT is missing evaluation metrics for labelled demo.');
  process.exit(1);
}

console.log(
  `PASS  ${workerFile} loaded in strict worker sandbox (${progressEvents.length} progress events, ${analysisResult.entityAlerts.length} entity alerts, evaluation present).`
);
