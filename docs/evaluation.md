# Evaluation & Performance Benchmarks

Fraud Sentinel computes evaluation metrics **strictly from independent ground-truth labels** (`tx.label`) inside [`src/core/eval/evaluation.ts`](../src/core/eval/evaluation.ts) — the **only** module in the codebase permitted to read `tx.label`. When an uploaded ledger has no ground-truth label column, `evaluation.available` is `false` and Precision, Recall, and F1 are **never fabricated** from rule outputs.

All measurements below were executed directly against the v1.0.0 engine with **zero synthetic noise injection**.

---

## Reproducible Environment & Command

- **Date measured:** `2026-12-27`
- **Runtime:** Node.js `v22.23.5` (`linux` / `x64`)
- **Hardware:** `Intel(R) Xeon(R) CPU @ 2.30GHz` (4 vCPUs)
- **Jurisdiction / Seed:** `US_FINCEN`, `seed: 42`, `enableIsolationForest: true`, `tierThresholds: { critical: 85, high: 60, medium: 35 }`
- **Positive prediction rule (`evaluation.ts`):** `tx.score >= thresholds.high (60)` OR `hasSanctionsRuleHit(tx.hits)`

Reproduce all tables below using:

```bash
npx tsx -e "
import { performance } from 'node:perf_hooks';
import { analyzeRawRecords, generateDemoLedger } from './src/core/engine.ts';

for (const normalCount of [120, 2000]) {
  const rows = generateDemoLedger({ seed: 42, includeGroundTruthLabels: true, normalCount });
  for (const profile of ['CONSERVATIVE', 'STANDARD', 'AGGRESSIVE'] as const) {
    const res = analyzeRawRecords(rows, { config: { profile, jurisdiction: 'US_FINCEN', seed: 42 } });
    console.log(normalCount, profile, res.evaluation);
  }
}

for (const totalTarget of [1000, 10000, 100000]) {
  const demoBase = generateDemoLedger({ seed: 42, includeGroundTruthLabels: false, normalCount: 0 }).length;
  const rows = generateDemoLedger({ seed: 42, includeGroundTruthLabels: false, normalCount: Math.max(0, totalTarget - demoBase) });
  const t0 = performance.now();
  const res = analyzeRawRecords(rows, { config: { profile: 'STANDARD', jurisdiction: 'US_FINCEN', seed: 42 } });
  console.log(totalTarget, res.summary.durationMs, (performance.now() - t0).toFixed(2));
}
"
```

---

## 1. Default Seeded Benchmark (`normalCount = 120`)

Dataset: `159` transactions total (`92` unique entities), **`38` positive rows (`23.90%`)**, `121` negative rows (including 1 hard-negative executive wire of `$54,000` to an individual and 1 hard-positive `$1,850` ACH prep transaction).

| Profile | TP | FP | TN | FN | Precision | Recall | F1 | FPR | PR-AUC | Recall@Top1% | Recall@Top5% | BTL Sample |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `CONSERVATIVE` | 11 | 0 | 121 | 27 | `1.0000` | `0.2895` | `0.4490` | `0.0000` | `0.8198` | `0.0526` | `0.2105` | 9 |
| `STANDARD` | 17 | 0 | 121 | 21 | `1.0000` | `0.4474` | `0.6182` | `0.0000` | `0.8452` | `0.0526` | `0.2105` | 8 |
| `AGGRESSIVE` | 17 | 0 | 121 | 21 | `1.0000` | `0.4474` | `0.6182` | `0.0000` | `0.8550` | `0.0526` | `0.2105` | 9 |

Transaction tier counts (`CRITICAL` / `HIGH` / `MEDIUM` / `LOW`):
- `CONSERVATIVE`: `1 / 10 / 5 / 143` (entity tiers: `2 / 15 / 8 / 67`)
- `STANDARD`: `4 / 13 / 7 / 135` (entity tiers: `10 / 14 / 12 / 56`)
- `AGGRESSIVE`: `11 / 6 / 8 / 134` (entity tiers: `17 / 7 / 13 / 55`)

### Why Transaction-Level Recall Is `0.4474` (Not `1.0000`)
In [`generateDemoLedger()`](../src/core/demo/generator.ts), **every leg** of a multi-leg scenario is labelled `is_fraud = 1` (e.g., all legs of the 4-hop peel chain, all 3 legs of the round-trip cycle, initial structuring legs, companion peel-off legs, plus the `$1,850` hard-positive ACH prep). Because Fraud Sentinel enforces **strict causality**, rules fire on the **completing/triggering transaction** rather than retroactively marking earlier legs, and single low-weight hits (`R13`, `R16`, `R17`, `R19` at weights `0.30`–`0.45`) score `MEDIUM` (`30`–`45`), which falls below the `HIGH` cutoff (`60`) used by the binary confusion matrix. Analysts inspect those entities via case rollup (`10 CRITICAL, 14 HIGH` entities under `STANDARD`) and Below-The-Line (BTL) sampling.

---

## 2. Larger Imbalanced Benchmark (`normalCount = 2,000`)

Dataset: `2,039` transactions total (`94` unique entities), **`38` positive rows (`1.86%`)**, `2,001` negative rows. Note that the synthetic generator samples all normal traffic from a **fixed pool** of 5 institutional senders, 28 retail accounts, and 8 merchants over 30 days, concentrating heavy volume onto a very small entity graph (mean ~22 txs/entity over 30 days).

| Profile | TP | FP | TN | FN | Precision | Recall | F1 | FPR | PR-AUC | Recall@Top1% | Recall@Top5% | BTL Sample |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `CONSERVATIVE` | 11 | 65 | 1,936 | 27 | `0.1447` | `0.2895` | `0.1930` | `0.0325` | `0.2014` | `0.2632` | `0.3158` | 50 |
| `STANDARD` | 17 | 255 | 1,746 | 21 | `0.0625` | `0.4474` | `0.1097` | `0.1274` | `0.1841` | `0.1053` | `0.3158` | 50 |
| `AGGRESSIVE` | 17 | 507 | 1,494 | 21 | `0.0324` | `0.4474` | `0.0605` | `0.2534` | `0.1688` | `0.1053` | `0.3684` | 50 |

Transaction tier counts (`CRITICAL` / `HIGH` / `MEDIUM` / `LOW`):
- `CONSERVATIVE`: `1 / 75 / 134 / 1,829` (entity tiers: `7 / 47 / 13 / 27`)
- `STANDARD`: `13 / 259 / 758 / 1,009` (entity tiers: `40 / 26 / 12 / 16`)
- `AGGRESSIVE`: `43 / 481 / 714 / 801` (entity tiers: `52 / 14 / 13 / 15`)

> **Key Takeaway:** Under class imbalance (`1.86%` prevalence) with dense fixed-pool accounts, un-tuned behavioral rules (`R08` Fan-Out, `R09` Fan-In, `R10` Velocity, `R06` Multi-Day) dominate alert volume and compress precision from `1.0000` (`normalCount=120`) to `0.0625` (`STANDARD`) or `0.1447` (`CONSERVATIVE`). Production compliance teams should raise `R08`/`R09`/`R10` thresholds or allow-list known treasury/payroll hubs using `ruleOverrides`.

---

## 3. Per-Rule Precision (`STANDARD`, `US_FINCEN`)

Measured across every rule that triggered at least once (`R02`, `R11`, `R18` had 0 hits on these 30-day synthetic datasets):

| Code | Rule Name | `normalCount=120` Hits | TP | Precision | `normalCount=2000` Hits | TP | Precision |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `R01` | OFAC Sanctions List Match | 1 | 1 | `1.0000` | 1 | 1 | `1.0000` |
| `R03` | Crypto Mixer / Tumbler Exposure | 2 | 2 | `1.0000` | 2 | 2 | `1.0000` |
| `R04` | Cash Structuring (24h Aggregation) | 1 | 1 | `1.0000` | 10 | 1 | `0.1000` |
| `R05` | Near-Threshold Structuring (7d) | 5 | 5 | `1.0000` | 5 | 5 | `1.0000` |
| `R06` | Multi-Day Sub-CTR Structuring (14d) | 0 | 0 | — | 79 | 0 | `0.0000` |
| `R07` | Rapid Pass-Through (Mule Flow) | 10 | 10 | `1.0000` | 11 | 10 | `0.9091` |
| `R08` | Fan-Out Disbursement | 2 | 2 | `1.0000` | 765 | 2 | `0.0026` |
| `R09` | Fan-In Consolidation | 2 | 2 | `1.0000` | 421 | 2 | `0.0048` |
| `R10` | Transaction Velocity Spike | 0 | 0 | — | 88 | 0 | `0.0000` |
| `R12` | Directed Round-Trip Cycle | 1 | 1 | `1.0000` | 1 | 1 | `1.0000` |
| `R13` | Cross-Chain Bridge Hop | 1 | 1 | `1.0000` | 1 | 1 | `1.0000` |
| `R14` | Crypto Peel Chain | 1 | 1 | `1.0000` | 1 | 1 | `1.0000` |
| `R15` | New Wallet Large Rapid Exit | 7 | 7 | `1.0000` | 7 | 7 | `1.0000` |
| `R16` | High-Value Wire to Unverified Party | 2 | 1 | `0.5000` | 2 | 1 | `0.5000` |
| `R17` | High-Value P2P Transfer | 1 | 1 | `1.0000` | 1 | 1 | `1.0000` |
| `R19` | High-Risk Jurisdiction Exposure | 2 | 2 | `1.0000` | 2 | 2 | `1.0000` |

---

## 4. Throughput & Latency Benchmarks

Measured with `STANDARD`, `US_FINCEN`, `seed: 42`, `includeGroundTruthLabels: false` (unlabelled synthetic generator with 90 unique entities packed into a 30-day window):

| Target Rows | Entities | Wall Time (incl. Normalize) | Engine Time (CSR + Rules + IF + Score) | Throughput (Wall) | Throughput (Engine) | Truncation Warnings |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `1,000` | 90 | `45.71 ms` | `37.79 ms` | `21,877 rows/s` | `26,462 rows/s` | `0` |
| `10,000` | 90 | `955.80 ms` | `869.89 ms` | `10,462 rows/s` | `11,496 rows/s` | `0` |
| `100,000` | 90 | `32,375.42 ms` | `31,695.79 ms` | `3,089 rows/s` | `3,155 rows/s` | `0` |

> **Scaling Note:** Because `generateDemoLedger` reuses only 90 entities regardless of row count, `100,000` rows over 30 days creates extreme per-node temporal density (~3,333 txs/day across 90 nodes), keeping rolling queues (`R06`, `R08`, `R09`, `R10`) and bounded DFS (`R12`) heavily saturated. Real-world sparse ledgers (tens of thousands of distinct wallets/accounts) experience substantially smaller per-node queues.

---

## 5. Evaluation Methodology Details

- **PR Curve:** Evaluated at 25 fixed score thresholds (`0, 4, 8, …, 96`), returning `{ threshold, precision, recall, alertRate }`.
- **PR-AUC:** Trapezoidal integration of precision over recall ascending (anchored at `recall = 0` with the precision of the lowest positive-recall point).
- **Recall@Top-$K$%:** Ranks labelled transactions by `(score DESC, effectiveUsd DESC, idx ASC)` and measures the fraction of all true positives captured within the top `ceil(N * 0.01)` and `ceil(N * 0.05)` rows.
- **Below-The-Line (BTL) Compliance Sample:** Deterministic Mulberry32 shuffle selecting up to 50 transactions with scores in `[thresholds.medium - 15, thresholds.high)` (`[20, 60)` under default thresholds), exportable via `exportBtlAuditSampleCsv()`.

## 6. Known Limitations of Synthetic Benchmarks

Synthetic benchmarks verify rule mechanics, causality, and regression stability — **they do not predict production SAR conversion rates**. Before tuning thresholds for a regulated institution, run evaluation against anonymized, historically adjudicated alerts and independent external benchmarks (e.g., Elliptic, IBM AMLWorld) using `npm run cli -- --input <ledger.csv> --output-json report.json`.
