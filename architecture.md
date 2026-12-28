# Fraud Sentinel Architecture

Fraud Sentinel (`v1.0.0`, schema `2026.12`) is a **zero-backend, client-side AML transaction monitoring, graph anomaly detection, and compliance case workspace**. All parsing, normalization, indexing, rule evaluation, unsupervised anomaly scoring, and export generation execute locally inside a dedicated browser Web Worker (or identically inside the headless Node.js CLI) sharing a single pure-TypeScript core engine (`src/core/`).

---

## 1. Architectural Principles

1. **Zero-Egress Privacy:** Production deployments serve [`public/_headers`](public/_headers) with `connect-src 'none'`. Financial ledgers never leave local memory; [`PrivacyBadge.tsx`](src/ui/PrivacyBadge.tsx) verifies zero external network requests at runtime using `PerformanceObserver`.
2. **Single Pure Core (`src/core/`):** Zero DOM or React imports inside `src/core/`. The browser Web Worker and Node.js CLI (`cli/fraud-sentinel.ts`) execute the exact same deterministic functions and Mulberry32 PRNG (`src/core/prng.ts`).
3. **Strict Causality & Label Isolation:** Valid rows are sorted strictly by `(ts ASC, rawRowNumber ASC)`. Every rule looks back only (`j <= i`). Ground-truth `tx.label` is read **solely** in [`src/core/eval/evaluation.ts`](src/core/eval/evaluation.ts) — never by rules or ML.
4. **Explainability Over Opacity:** Every risk score derives from exact Noisy-OR probability combination with leave-one-out marginal attributions (`deltaScore`), exact supporting transaction references, and regulatory citations.
5. **Main-Thread Responsiveness:** Heavy parsing and scoring run inside [`src/workers/engine.worker.ts`](src/workers/engine.worker.ts); large result tables virtualize rows via `@tanstack/react-virtual`.

---

## 2. High-Level Data Flow

```mermaid
flowchart LR
    U["User Upload (.csv / .tsv / .txt / .xlsx) or Demo Seed"] --> WC["workerClient.ts (ArrayBuffer transfer)"]
    CLI["cli/fraud-sentinel.ts (Node.js 22)"] --> CORE
    WC --> W["engine.worker.ts (Dedicated Module Worker)"]

    subgraph CORE["Pure Core Engine (src/core/)"]
        P["fileParser.ts (PapaParse raw + read-excel-file)"]
        M["mapper.ts (autoDetectColumnMapping)"]
        N["normalize/ (amount, time, address, currency, records)"]
        IDX["index/adjacency.ts (Int32Array CSR Index)"]
        R["rules/ (R01-R19: screening, window, graph, fiat)"]
        G["graph/features.ts + scc.ts (10 features, PageRank)"]
        IF["ml/isolationForest.ts (100 trees, seeded Mulberry32)"]
        S["score/ (noisyOr, entityRollup, whatIf)"]
        E["eval/evaluation.ts (ONLY reader of tx.label)"]
        P --> M --> N --> IDX
        IDX --> R
        IDX --> G --> IF
        R --> S
        IF --> S
        S --> E
    end

    W --> CORE
    W -->|"PROGRESS / PARSE_PREVIEW / ANALYSIS_RESULT"| APP["App.tsx (React 19 State)"]
    APP --> UI["OverviewPanel / Virtualized Tables / EntityCaseModal / EgoNetworkGraph"]
    APP --> EXP["exporters.ts (CSV / XLSX / JSON / HTML SAR-Support)"]
    APP -.->|"Opt-in only (off by default)"| IDB["sessionStore.ts (IndexedDB via idb-keyval)"]
```

---

## 3. Web Worker Isolation & Lifecycle

[`src/workers/workerClient.ts`](src/workers/workerClient.ts) wraps [`src/workers/engine.worker.ts`](src/workers/engine.worker.ts) behind a typed request/response RPC protocol (and provides a synchronous/in-process fallback when `Worker` is undefined, such as unit tests).

```mermaid
sequenceDiagram
    participant UI as App.tsx (Main Thread)
    participant WC as engineWorkerClient
    participant WK as engine.worker.ts

    UI->>WC: parsePreview(buffer, fileName)
    WC->>WK: postMessage(PARSE_PREVIEW, [buffer]) (zero-copy transfer)
    WK-->>WC: PROGRESS (PARSING: SHA-256 hash)
    WK-->>WC: PROGRESS (PARSING: parse & detect schema)
    WK-->>UI: PARSE_PREVIEW_RESULT (headers, 20 sample rows, suggestedMapping, inputSha256)

    Note over UI: User reviews/adjusts column mapping, jurisdiction, profile
    UI->>WC: runAnalysis(mapping, config)
    WC->>WK: postMessage(RUN_ANALYSIS)
    WK-->>WC: PROGRESS (NORMALISING -> INDEXING -> EVALUATING_RULES -> GRAPH_ANOMALY -> SCORING -> COMPLETE)
    WK-->>UI: ANALYSIS_RESULT (summary, quality, transactions, entityAlerts, evaluation)

    alt User cancels scan mid-flight
        UI->>WC: cancelScan()
        WC->>WK: worker.terminate()
    else User changes rules/profile
        UI->>WC: rerunAnalysis(newConfig)
        WC->>WK: postMessage(RERUN_ANALYSIS) (reuses stagedRows in worker RAM)
    else User clicks Purge Local Data
        UI->>WC: clearStaged()
        WC->>WK: postMessage(CLEAR_STAGED)
    end
```

---

## 4. Module Directory Map

| Path | Responsibility |
| --- | --- |
| `src/core/types.ts` | Canonical TypeScript interfaces for transactions, hits, entities, evaluation, progress, and results |
| `src/core/contracts.ts` | `MAX_FILE_SIZE_BYTES` (100 MB), `MAX_ROWS` (2M), `MAX_COLUMNS` (200), `LedgerAdjacencyIndex`, API contracts |
| `src/core/schema.ts` | Zod config validation (`EngineConfigSchema`, `TierThresholdsSchema`), default config, profile multipliers |
| `src/core/version.ts` | `ENGINE_NAME`, `ENGINE_VERSION` (`1.0.0`), `ENGINE_SCHEMA_VERSION` (`2026.12`), `LEGAL_DISCLAIMER` |
| `src/core/prng.ts` | Deterministic 32-bit Mulberry32 PRNG (`createSeededRng`, `seededInt`, `seededPick`, `seededShuffle`) |
| `src/core/dataLayer.ts` | Barrel export for ingestion, normalization, CSR indexing, and screening lookups |
| `src/core/ingest/fileParser.ts` | Prototype-safe CSV/TSV (`papaparse` raw matrix) and `.xlsx` (`read-excel-file`) parser; rejects `.xls` |
| `src/core/ingest/mapper.ts` | Priority-ordered auto-mapping across 16 canonical fields and US/EU number-format sniffing |
| `src/core/normalize/` | `address.ts` (EVM lowercasing + `anon:` isolation), `amount.ts`, `time.ts`, `currency.ts` (`2026-12-01` FX), `csvSanitize.ts`, `records.ts` |
| `src/core/index/adjacency.ts` | $O(N + V)$ Compressed Sparse Row (CSR) adjacency index using `Int32Array` & `Uint8Array` |
| `src/core/lists/` | Versioned JSON snapshots (`ofac-sdn-crypto.json`, `mixers.json`, `bridges.json`, `vasps.json`), `highRiskCountries.ts`, `jurisdictions.ts`, `screening.ts` |
| `src/core/rules/` | `registry.ts` (19 rules + overrides), `runRules.ts` (orchestrator + dedupe), `screeningRules.ts` (`R01`–`R03`, `R19`), `windowRules.ts` (`R04`–`R11`, `R15`, `R18`), `graphRules.ts` (`R12`–`R14`), `fiatRules.ts` (`R16`, `R17`) |
| `src/core/graph/` | `features.ts` (PageRank, entropy, CV, ratios), `scc.ts` (iterative Tarjan SCC), `egoGraph.ts` (1/2-hop ego-network extraction) |
| `src/core/ml/isolationForest.ts` | Zero-dependency seeded Isolation Forest (100 trees, `ψ = 256`, gated at ≥ 20 entities, `s > 0.5`, cap `0.25`) |
| `src/core/score/` | `noisyOr.ts` (Noisy-OR + exact leave-one-out `deltaScore`), `entityRollup.ts` (typology-max rollup), `whatIf.ts` |
| `src/core/eval/evaluation.ts` | Ground-truth-only metrics: confusion matrix, PR curve, PR-AUC, Recall@Top1%/5%, per-rule precision, BTL sample |
| `src/core/demo/generator.ts` | Byte-identical seeded synthetic ledger covering major typologies + realistic normal traffic |
| `src/core/engine.ts` | Top-level `analyzeNormalizedLedger`, `analyzeRawRecords`, and `ENGINE` facade |
| `src/workers/` | `engine.worker.ts` (worker runtime + SHA-256 hashing + staging) and `workerClient.ts` (RPC + fallback) |
| `src/features/upload/` | `UploadScreen.tsx` (drag-and-drop file upload + unlabelled demo / labelled benchmark triggers) |
| `src/features/mapping/` | `MappingReviewScreen.tsx` (interactive column mapping, locale number mode, default currency) |
| `src/features/overview/` | `OverviewPanel.tsx` (KPI cards, daily volume/alert timeline, typology breakdown, data quality summary) |
| `src/features/alerts/` | `EntityAlertsTable.tsx` (virtualized via `@tanstack/react-virtual`, sort/filter/quick-disposition) |
| `src/features/transactions/` | `TransactionsTable.tsx` (virtualized via `@tanstack/react-virtual`, search/tier/typology/channel filters) |
| `src/features/entity/` | `EntityCaseModal.tsx` (case review, rule evidence, disposition notes) & `EgoNetworkGraph.tsx` (SVG network graph) |
| `src/features/modals/` | `EvaluationModal.tsx` (ground-truth PR metrics + BTL export) & `MethodologyModal.tsx` (rules + lists metadata) |
| `src/features/export/` | `exporters.ts` (injection-safe CSV, multi-sheet `.xlsx`, BTL CSV, JSON case pack, escaped HTML SAR-support report) |
| `src/features/storage/` | `sessionStore.ts` (theme in `localStorage`; opt-in IndexedDB session snapshot via `idb-keyval`; 1-click purge) |
| `src/ui/` | Shared primitives: `PrivacyBadge.tsx`, `RiskBadge.tsx`, `CopyButton.tsx`, `Modal.tsx` |
| `src/App.tsx` | Top-level 4-step workspace shell (`upload` → `mapping` → `scanning` → `results`) |
| `cli/fraud-sentinel.ts` | Headless Node.js CLI wrapping `src/core/` with CSV, JSON, and entity case-pack outputs |
| `scripts/update-ofac-list.mjs` | Offline `--verify` integrity checker (CI) and online `--fetch` US Treasury OFAC SDN XML updater |

---

## 5. CSR Adjacency Index Design

To avoid allocating millions of per-node JS arrays during rule evaluation and graph feature extraction, [`buildAdjacencyIndex()`](src/core/index/adjacency.ts) packs all directed edges into flat typed arrays in two $O(N + V)$ passes:

- `outOffsets`: `Int32Array(V + 1)` — prefix-sum start/end offsets per sender
- `outTxIdxs`: `Int32Array(N)` — chronologically sorted outgoing transaction indices
- `inOffsets`: `Int32Array(V + 1)` — prefix-sum start/end offsets per receiver
- `inTxIdxs`: `Int32Array(N)` — chronologically sorted incoming transaction indices
- `isSyntheticEntity`: `Uint8Array(V)` — `1` for `anon:from:*` / `anon:to:*` placeholders

`getOutTxIdxs(e)` and `getInTxIdxs(e)` return zero-copy `.subarray()` views sorted strictly by timestamp.

---

## 6. Screening List Governance & Offline Packaging

All screening snapshots are statically imported into the bundle (`src/core/lists/screening.ts`) so zero runtime HTTP fetches occur:

- `ofac-sdn-crypto.json` (30 entries, `2026.12.1`) — active OFAC SDN crypto addresses (+ `DEMO-SENTINEL-001` test fixture)
- `mixers.json` (14 entries, `2026.12.1`) — mixer/CoinJoin indicators (Tornado Cash delisted by OFAC on 2025-03-21 → `R03`, not `R01`)
- `bridges.json` (16 entries, `2026.12.1`) — cross-chain bridge contracts & protocol patterns
- `vasps.json` (14 entries, `2026.12.1`) — regulated VASP & fintech platform patterns
- `highRiskCountries.ts` (21 ISO-2 codes, Oct 28–30, 2026 FATF plenary snapshot) — 3 Call-for-Action + 18 Increased Monitoring

Short pattern tokens (`length <= 4`, e.g., `hop`, `okx`, `wise`) compile to word-boundary regular expressions in `screening.ts` to prevent substring false positives such as `"shop"` or `"clockwise"`.

---

## 7. Build & Deployment Topology

`npm run build` runs `tsc --noEmit && vite build`, emitting a static SPA bundle in `dist/` with self-hosted `@fontsource/lora` and `@fontsource/playfair-display` fonts and a bundled ES module Web Worker. Deploy `dist/` to Cloudflare Pages, Netlify, or any static host/CDN configured to serve the HTTP headers in [`public/_headers`](public/_headers). No backend API server or database is required.
