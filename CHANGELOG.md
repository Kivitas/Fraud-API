# Changelog

All notable changes to Fraud Sentinel are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.0.0] — 2026-12-27

Complete ground-up integrity, security, detection, performance, and UX overhaul replacing the legacy JavaScript prototype (`src/lib/analyzer.js` / `App.jsx`).

### Added
- **Strictly causal 19-rule AML detection engine (`src/core/rules/`)**:
  - Screening & jurisdictional rules (`R01`–`R03`, `R19`) including 2-hop causal indirect mixer taint tracking (72h window).
  - Rolling-window structuring, FIFO mule pass-through, fan-out/fan-in, MAD-based velocity spike, 90-day dormancy reactivation, new-wallet rapid exit, and round-amount rules (`R04`–`R11`, `R15`, `R18`).
  - Causal directed round-trip cycle detection (bounded iterative DFS, lengths 2–5, 7d), cross-chain bridge hopping, and crypto peel-chain tracking (`R12`–`R14`).
  - Fiat & consumer payment app rules (`R16`, `R17`).
- **Exact Noisy-OR probability scoring & attribution (`src/core/score/`)**:
  - Transaction-level Noisy-OR combination `p = 1 - Π(1 - w_i)` with exact leave-one-out marginal attributions `Δ_i = s(R) - s(R \ {i})`.
  - Entity typology-max rollup with deterministic sanctions override (`R01`/`R02` → `CRITICAL`).
  - Non-mutating interactive threshold what-if simulation (`whatIf.ts`).
- **CSR graph engine & deterministic ML (`src/core/index/`, `src/core/graph/`, `src/core/ml/`)**:
  - Zero-allocation `Int32Array` Compressed Sparse Row (CSR) time-sorted adjacency index built in $O(N + V)$.
  - Entity behavioral features (in/out counts & volumes, unique counterparties, in/out ratio, Shannon amount entropy, inter-arrival CV, damped PageRank) and stack-safe iterative Tarjan SCC analytics (`scc.ts`).
  - Deterministic Mulberry32-seeded Isolation Forest (100 trees, subsample `ψ = 256`, gated at `≥ 20` non-synthetic entities, `s > 0.5`, and weight cap `0.25`).
  - 1- and 2-hop ego-network extraction with parallel edge aggregation (`egoGraph.ts`).
- **Honest evaluation & audit tooling (`src/core/eval/`, `src/core/demo/`)**:
  - Strict label isolation: `tx.label` is read **only** inside `evaluation.ts`, never by rules or ML.
  - Real Confusion Matrix (`TP/FP/TN/FN`), Precision, Recall, F1, FPR, 25-point PR curve, trapezoidal PR-AUC, Recall@Top-1%, Recall@Top-5%, per-rule precision, and deterministic Below-The-Line (BTL) sample (up to 50 transactions).
  - Byte-identical seeded synthetic ledger generator (`generator.ts`) with unlabelled default mode and opt-in ground-truth benchmark mode.
- **Canonical ingestion & normalization (`src/core/ingest/`, `src/core/normalize/`)**:
  - Priority-ordered column auto-mapping across 16 canonical fields with interactive mapping review UI.
  - Strict US/EU/AUTO number parsing, ISO/SQL/Unix/Excel-serial timestamp parsing (never falling back to `Date.now()`), EVM lowercase address normalization, and per-row synthetic `anon:` endpoint isolation.
  - Dated offline FX reference snapshot (`2026-12-01`) where unknown currencies remain explicitly unpriced rather than defaulting 1:1 to USD.
  - Quantitative Data Quality score (0–100) with sample rejected-row previews.
- **Versioned offline screening lists & jurisdictions (`src/core/lists/`)**:
  - Bundled `ofac-sdn-crypto.json` (30 entries), `mixers.json` (14 entries), `bridges.json` (16 entries), `vasps.json` (14 entries), and `highRiskCountries.ts` (21 ISO-2 codes: 3 Call-for-Action + 18 Increased Monitoring, Oct 28–30, 2026 FATF plenary snapshot).
  - Explicit regulatory nuance: Tornado Cash immutable smart contracts (delisted by OFAC on 2025-03-21) map to `R03` obfuscation risk rather than automatic `R01` sanctions hits.
  - Multi-jurisdiction threshold matrix (`US_FINCEN`, `EU_AMLD`, `UK_FCA`, `FATF_GLOBAL`) and sensitivity profiles (`CONSERVATIVE`, `STANDARD`, `AGGRESSIVE`).
- **Off-main-thread Web Worker & virtualized compliance workspace (`src/workers/`, `src/features/`, `src/ui/`)**:
  - Full parsing, normalization, indexing, rule evaluation, and ML execution inside `engine.worker.ts` with cancellable progress events and main-thread fallback for non-Worker environments.
  - Virtualized `EntityAlertsTable` and `TransactionsTable` powered by `@tanstack/react-virtual`.
  - Entity Case Modal with disposition workflow (`OPEN`, `REVIEWED`, `ESCALATED`, `FALSE_POSITIVE`, `CONFIRMED_FRAUD`), interactive ego-network graph, and SAR-support JSON/HTML exports.
  - Self-hosted `@fontsource/lora` and `@fontsource/playfair-display` fonts for zero external font requests.
  - Opt-in IndexedDB session persistence (`idb-keyval`) with 1-click full local purge.
  - Live `PrivacyBadge` backed by `PerformanceObserver` confirming `0 External Requests · Local Only`.
- **Headless CLI & testing infrastructure (`cli/`, `tests/`, `scripts/`)**:
  - `scripts/update-ofac-list.mjs` supporting offline `--verify` (schema, uniqueness, canonical SHA-256) and online `--fetch` (US Treasury OFAC SDN XML parser with safety guard and demo fixture preservation).
  - Automated CI/CD workflows (`.github/workflows/ci.yml`, `.github/workflows/update-ofac-list.yml`) and `.github/dependabot.yml`.
  - Documentation suite (`README.md`, `architecture.md`, `SECURITY.md`, `docs/typologies.md`, `docs/scoring.md`, `docs/data-contract.md`, `docs/evaluation.md`, `docs/threat-model.md`).

### Changed
- Replaced vulnerable SheetJS (`xlsx`) with CVE-free `read-excel-file` (`.xlsx` only) and `write-excel-file` for exports.
- Replaced simulated logistic regression + synthetic noise injection (`~2% FP / ~4% FN`) with deterministic, auditable AML rules, Noisy-OR probability math, and honest ground-truth evaluation.
- Hardened Content Security Policy (`index.html` for dev HMR; `public/_headers` with strict `connect-src 'none'` for production static hosts) and added COOP/CORP/XFO/Permissions-Policy headers.
- Enforced strict TypeScript (`tsc --noEmit`), `oxlint`, Vitest coverage over `src/core/**/*.ts`, and `npm audit --audit-level=high` in CI on Node 22 LTS.
- Corrected repository clone URL to `https://github.com/Kivitas/Fraud-API.git`.

### Security
- Rejected legacy `.xls` (BIFF) files on upload.
- Enforced hard ingestion limits: 100 MB file size, 200 columns, and 2,000,000 rows.
- Eliminated prototype pollution during CSV/XLSX ingestion and mapping via raw matrix parsing, forbidden-key filtering (`__proto__`, `constructor`, `prototype`), and `Object.defineProperty`.
- Added OWASP CSV formula-injection neutralization (`escapeCsvCell`) to all CSV and XLSX exports.
- Escaped all dynamic fields in standalone SAR-support HTML case reports (`escapeHtml`).
