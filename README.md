# Fraud Sentinel

**Zero-Knowledge, Client-Side AML Transaction Monitoring & Compliance Case Workspace (`v1.0.0`)**

Fraud Sentinel analyzes `.csv`, `.tsv`, `.txt`, and `.xlsx` financial ledgers (crypto, fiat, or hybrid) entirely in your browser or headless via Node.js CLI. Financial records **never leave local memory** — production builds enforce `connect-src 'none'` via HTTP headers and verify zero external requests live inside the UI.

> **Decision-Support Disclaimer:** Fraud Sentinel is a decision-support compliance screening tool only. It is **not** legal or regulatory advice, nor certified automated SAR-filing software. All alerts, risk scores, and narratives require qualified human analyst review.

---

## Highlights

- **19 Strictly Causal AML Detection Rules (`R01`–`R19`):** Covers OFAC SDN sanctions matching, declared sanctions metadata, direct & 2-hop indirect mixer taint (respecting the March 2025 Tornado Cash OFAC delisting), 24h/7d/14d structuring, 48h FIFO mule pass-through, fan-out/fan-in, MAD-based velocity spikes, 90-day dormancy reactivation, bounded-DFS directed round-trip cycles, cross-chain bridge hopping, peel chains, new-wallet rapid exits, high-value unverified wires, P2P thresholds, round amounts, and FATF high-risk jurisdictions.
- **Exact Noisy-OR Scoring & Attribution:** Combines triggered rule weights via $p = 1 - \prod(1 - w_i)$ with exact leave-one-out marginal contributions ($\Delta_i = s(R) - s(R \setminus \{i\})$) and typology-max entity rollup preventing duplicate-rule saturation.
- **Deterministic Isolation Forest (Gated Secondary Signal):** Zero-dependency Mulberry32-seeded Isolation Forest (`100` trees, `ψ = 256`) over 10 graph/behavioral features (including damped PageRank, Shannon amount entropy, and inter-arrival CV), gated at `≥ 20` non-synthetic entities, `s > 0.5`, and capped at `0.25` weight (`≤ 25` points alone).
- **CSR `Int32Array` Graph Engine:** Builds time-sorted incoming/outgoing adjacency views in $O(N + V)$ using flat typed arrays, plus iterative Tarjan SCC analytics and 1-/2-hop ego-network extraction.
- **Web Worker + Virtualized UI:** All parsing, normalization, indexing, rule evaluation, and ML execute off the main thread inside `src/workers/engine.worker.ts` with cancellable progress reporting. Large alert and transaction tables virtualize rows via `@tanstack/react-virtual`.
- **Hardened Security & Honest Evaluation:** CVE-free `read-excel-file` (`.xls` rejected), 100 MB / 200 col / 2M row caps, prototype-pollution-safe raw matrix parsing, OWASP CSV/XLSX formula-injection neutralization, escaped HTML SAR-support exports, self-hosted fonts, opt-in IndexedDB session storage with 1-click purge, and strict `tx.label` isolation (Precision/Recall/F1 are **never fabricated** on unlabelled data).

---

## Quick Start

### Prerequisites
- [Node.js](https://nodejs.org/) **22 LTS** recommended (minimum `>= 20.0.0`; see [`.nvmrc`](.nvmrc))

### Install & Run Web Workspace

```bash
git clone https://github.com/Kivitas/Fraud-API.git
cd Fraud-API
npm ci
npm run dev
```

From the Upload screen you can drop a `.csv`/`.tsv`/`.txt`/`.xlsx` ledger, load an **unlabelled synthetic demo ledger**, or run the **labelled synthetic benchmark** to inspect live ground-truth metrics.

### Verification, Tests & Production Build

```bash
node scripts/update-ofac-list.mjs --verify   # Offline SHA-256 & schema check for all 4 JSON lists
npm run lint                                 # oxlint across src, cli, tests
npm run typecheck                            # tsc --noEmit
npm run test:coverage                        # Vitest unit & property tests + V8 coverage on src/core/
npm run build                                # Production static bundle -> dist/
```

---

## Headless CLI Usage

Run the exact same `src/core/` engine offline from Node.js using [`cli/fraud-sentinel.ts`](cli/fraud-sentinel.ts):

```bash
# Display all CLI flags
npm run cli -- --help

# Analyze a local CSV/TSV/XLSX ledger and write OWASP-safe CSV + full JSON report
npm run cli -- --input ./ledger.csv --jurisdiction EU_AMLD --profile STANDARD \
  --output-csv ./out/scored.csv --output-json ./out/report.json

# Run the seeded labelled benchmark (reproducible ground-truth metrics)
npm run cli -- --benchmark --seed 42 --normal-count 120 --profile STANDARD \
  --output-json ./out/benchmark.json

# Export a deterministic JSON case pack for a specific entity address
npm run cli -- --demo --case-pack 0x098b716b8aaf21512996dc57eb0615e2383e2f96 \
  --case-out ./out/case-lazarus.json
```

Supported flags: `--input <path>`, `--demo`, `--benchmark`, `--seed <int>`, `--normal-count <int>`, `--jurisdiction <US_FINCEN|EU_AMLD|UK_FCA|FATF_GLOBAL>`, `--profile <CONSERVATIVE|STANDARD|AGGRESSIVE>`, `--no-if`, `--output-csv <path>`, `--output-json <path>`, `--case-pack <address>`, `--case-out <path>`, `--help`.

---

## AML Rule Catalogue Summary (`US_FINCEN` / `STANDARD`)

| Code | Name | Typology | Severity | Weight | Window |
| --- | --- | --- | --- | :---: | --- |
| `R01` | OFAC Sanctions List Match | Sanctions Evasion | `CRITICAL` | `0.95` | Single tx |
| `R02` | Declared Sanctions Exposure | Sanctions Evasion | `CRITICAL` | `0.90` | Single tx |
| `R03` | Crypto Mixer / Tumbler Exposure | Mixing & Obfuscation | `HIGH` | `0.70` / `0.40` | Direct / 72h 2-hop |
| `R04` | Cash Structuring (24h Aggregation) | Structuring | `HIGH` | `0.75` | 24h |
| `R05` | Near-Threshold Structuring (7d) | Structuring | `HIGH` | `0.60` | 7d |
| `R06` | Multi-Day Sub-CTR Structuring (14d) | Structuring | `MEDIUM` | `0.55` | 14d |
| `R07` | Rapid Pass-Through (Mule Flow) | Pass-Through / Mule | `HIGH` | `0.65` | 48h FIFO |
| `R08` | Fan-Out Disbursement | Fan-Out / Smurfing | `MEDIUM` | `0.40` | 24h |
| `R09` | Fan-In Consolidation | Fan-In / Consolidation | `MEDIUM` | `0.40` | 24h |
| `R10` | Transaction Velocity Spike | Velocity Anomaly | `MEDIUM` | `0.30` | 24h vs ≥7d MAD |
| `R11` | Dormant Account Reactivation Burst | Dormancy Reactivation | `MEDIUM` | `0.35` | ≥90d gap → 7d |
| `R12` | Directed Round-Trip Cycle | Circular Flow / Wash | `HIGH` | `0.60` | 7d (len 2–5) |
| `R13` | Cross-Chain Bridge Hop | Chain Hopping | `MEDIUM` | `0.45` | 24h |
| `R14` | Crypto Peel Chain | Peel Chain | `HIGH` | `0.50` | 72h (≥4 hops) |
| `R15` | New Wallet Large Rapid Exit | New Wallet Exit | `MEDIUM` | `0.45` | 24h |
| `R16` | High-Value Wire to Unverified Party | High-Value Fiat | `HIGH` | `0.45` | Single tx |
| `R17` | High-Value P2P Transfer | P2P Abuse | `MEDIUM` | `0.30` | Single / 7d |
| `R18` | Repeated Round-Amount Transfers | Structuring | `LOW` | `0.20` | 7d |
| `R19` | High-Risk Jurisdiction Exposure | Jurisdictional Risk | `MEDIUM` | `0.40` | Single tx |

Full mathematical conditions, regulatory citations, Tornado Cash 2025 delisting note, and false-positive caveats: [`docs/typologies.md`](docs/typologies.md).

---

## Measured Benchmark Summary

Real reproducible runs on Node.js `v22.23.5` (`Intel Xeon @ 2.30GHz`, 4 vCPUs, `US_FINCEN`, `STANDARD`, `seed: 42`, **zero synthetic noise**):

| Benchmark Dataset | Rows | Positives | TP / FP / TN / FN | Precision | Recall | F1 | PR-AUC |
| --- | ---: | ---: | --- | ---: | ---: | ---: | ---: |
| Default seeded (`normalCount=120`) | 159 | 38 (`23.90%`) | `17 / 0 / 121 / 21` | `1.0000` | `0.4474` | `0.6182` | `0.8452` |
| Imbalanced (`normalCount=2000`) | 2,039 | 38 (`1.86%`) | `17 / 255 / 1746 / 21` | `0.0625` | `0.4474` | `0.1097` | `0.1841` |

Measured throughput (`STANDARD`, unlabelled synthetic generator with 90 reused entities):
- **1,000 rows:** `37.79 ms` engine (`26,462 rows/s`), `45.71 ms` wall
- **10,000 rows:** `869.89 ms` engine (`11,496 rows/s`), `955.80 ms` wall
- **100,000 rows:** `31,695.79 ms` engine (`3,155 rows/s`), `32,375.42 ms` wall

See [`docs/evaluation.md`](docs/evaluation.md) for all three sensitivity profiles, per-rule precision, why causal multi-leg recall is `0.4474`, why fixed-pool density depresses precision at `normalCount=2000`, and exact reproduction commands.

---

## Screening List Tooling

Four bundled JSON snapshots in `src/core/lists/` are verified offline in CI:
- `ofac-sdn-crypto.json` (30 entries, `2026-12-01`)
- `mixers.json` (14 entries, `2026-12-01`)
- `bridges.json` (16 entries, `2026-12-01`)
- `vasps.json` (14 entries, `2026-12-01`)

```bash
# Offline integrity check (run in CI, zero network access)
node scripts/update-ofac-list.mjs --verify

# Refresh OFAC SDN digital currency addresses from US Treasury SDN.XML
node scripts/update-ofac-list.mjs --fetch
```

A scheduled GitHub Actions workflow ([`.github/workflows/update-ofac-list.yml`](.github/workflows/update-ofac-list.yml)) refreshes `ofac-sdn-crypto.json` weekly and opens a PR after verification and tests pass.

---

## Deployment

Build the static bundle with `npm run build` and deploy `dist/` to **Cloudflare Pages**, **Netlify**, or any CDN/static host.

**Required Production Header Enforcement:** Ensure your host serves the headers defined in [`public/_headers`](public/_headers) — specifically `Content-Security-Policy` with `connect-src 'none'`, `frame-ancestors 'none'`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Cross-Origin-Opener-Policy: same-origin`, and `Cross-Origin-Resource-Policy: same-origin`.

---

## Documentation

- [`architecture.md`](architecture.md) — System design, Mermaid data-flow & Web Worker diagrams, CSR index, and file map
- [`docs/typologies.md`](docs/typologies.md) — Full specifications, citations, and caveats for `R01`–`R19`
- [`docs/scoring.md`](docs/scoring.md) — Noisy-OR, exact marginal attribution, typology-max rollup, Isolation Forest, profiles & jurisdictions
- [`docs/data-contract.md`](docs/data-contract.md) — Canonical schema, auto-mapping aliases, US/EU parsing, timestamps, FX snapshot, Data Quality score
- [`docs/evaluation.md`](docs/evaluation.md) — Reproducible benchmark commands, confusion matrices, per-rule precision, and throughput
- [`docs/threat-model.md`](docs/threat-model.md) — Zero-egress CSP, parser hardening, prototype-pollution & CSV/HTML injection defenses, residual risks
- [`SECURITY.md`](SECURITY.md) — Vulnerability disclosure policy and supported versions
- [`CHANGELOG.md`](CHANGELOG.md) — Release history (`v1.0.0` overhaul)

## License

MIT License — see [`LICENSE`](LICENSE).
