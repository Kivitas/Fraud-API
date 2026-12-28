# Risk Scoring, Attribution & Threshold Methodology

Fraud Sentinel replaces opaque black-box scoring with **auditable, exact Noisy-OR probability combination**, **leave-one-out marginal attribution**, **typology-max entity rollup**, and a **gated deterministic Isolation Forest** secondary signal.

Source modules:
- [`src/core/score/noisyOr.ts`](../src/core/score/noisyOr.ts)
- [`src/core/score/entityRollup.ts`](../src/core/score/entityRollup.ts)
- [`src/core/score/whatIf.ts`](../src/core/score/whatIf.ts)
- [`src/core/ml/isolationForest.ts`](../src/core/ml/isolationForest.ts)
- [`src/core/schema.ts`](../src/core/schema.ts)
- [`src/core/lists/jurisdictions.ts`](../src/core/lists/jurisdictions.ts)

---

## 1. Transaction-Level Noisy-OR Combination

Each triggered rule hit $i \in R$ carries an effective probability weight $w_i \in [0.01, 0.99]$ (clamped to two-decimal-safe precision rounded to 4 decimals via `clampWeight`). Duplicate hits for the same `(txIdx, ruleId)` are collapsed upstream in [`runRules.ts`](../src/core/rules/runRules.ts), keeping the higher weight.

Assuming conditionally independent rule signals, the combined transaction suspicion probability is:

$$p(R) = 1 - \prod_{i \in R} (1 - w_i)$$

If $R = \emptyset$, then $p(\emptyset) = 0$. The 0–100 display score is:

$$s(R) = \operatorname{round}_2\!\big(100 \cdot p(R)\big)$$

### Key Properties
- **Monotonicity:** Adding any positive rule hit strictly increases $s(R)$ toward 100 without saturating prematurely at linear sums $> 100$.
- **Interpretability:** A single `R01` sanctions hit (`0.95`) yields `95.00`; two independent `0.40` hits yield $1 - 0.6^2 = 0.64 \rightarrow 64.00$.
- **Bounds:** Strictly bounded in $[0, 100]$.

---

## 2. Exact Marginal Leave-One-Out Attribution

For every triggered rule hit $i \in R$, Fraud Sentinel computes the **exact** marginal score contribution `deltaScore` ($\Delta_i$):

$$\Delta_i = \operatorname{round}_2\!\Big(100 \cdot \big(p(R) - p(R \setminus \{i\})\big)\Big)$$

This answers the analyst question: *"How many points would drop off this alert if rule $i$ were removed?"* Hits are sorted descending by `(deltaScore, weight, severityRank, ruleId)`.

> **Note:** Because Noisy-OR is sub-additive, $\sum_{i \in R} \Delta_i \le s(R)$ when $|R| \ge 2$. The sum equals $s(R)$ exactly when $|R| = 1$.

Primary typology selection (`pickPrimaryTypology`) picks the hit with the highest `(weight, severityRank, ruleId ASC)` — defaulting to `"Standard Low Risk"` when no rules fire.

---

## 3. Entity-Level Typology-Max Rollup

Transactions roll up into entities (`EntityAlert`) inside [`entityRollup.ts`](../src/core/score/entityRollup.ts). To prevent an entity that repeats the same structuring rule 50 times from trivially compounding to `99.99`, entity aggregation **groups hits by distinct `typology` and keeps only the maximum weight per typology** before applying Noisy-OR:

1. For each entity `eid`, collect the best (highest-weight) hit per triggered `ruleId` across all transactions where `fromId === eid` or `toId === eid`.
2. For each distinct typology $T$, compute $w_T = \max \{ w_h : h.\text{typology} = T \}$.
3. Append the optional Isolation Forest anomaly weight $w_{\text{IF}}$ if `enableIsolationForest` is true and the entity is anomaly-flagged (see Section 4).
4. Compute entity probability:
   $$p_{\text{entity}} = 1 - \left[\prod_{T} (1 - w_T)\right] \cdot (1 - w_{\text{IF}})$$
   $$s_{\text{entity}} = \operatorname{round}_2(100 \cdot p_{\text{entity}})$$
5. Compute exact leave-one-out `deltaScore` for each rule hit on `p_entity` (removing that hit and recomputing the typology-max Noisy-OR with `w_IF` held fixed).

**Synthetic `anon:*` endpoints:** Missing/placeholder endpoints are excluded from entity alerts **unless** they directly triggered a rule (e.g., an anonymous transaction tagged `is_sanctioned=true`).

---

## 4. Deterministic Isolation Forest (Secondary Unsupervised Signal)

[`src/core/ml/isolationForest.ts`](../src/core/ml/isolationForest.ts) implements the Liu, Ting & Zhou (2008) Isolation Forest algorithm with zero external dependencies and a Mulberry32 deterministic PRNG (`seed = 42` default).

### Input Feature Vector (10 Graph & Behavioural Features)
Computed per entity in [`src/core/graph/features.ts`](../src/core/graph/features.ts) (never reading `tx.label`):
1. $\ln(1 + \text{inCount})$
2. $\ln(1 + \text{outCount})$
3. $\ln(1 + \text{totalInUsd})$
4. $\ln(1 + \text{totalOutUsd})$
5. $\ln(1 + \text{uniqueSenders})$
6. $\ln(1 + \text{uniqueReceivers})$
7. $\ln(1 + \text{inOutRatio})$ (capped at `100`)
8. `amountEntropy` (Shannon entropy, base 2, over 10 USD amount bins)
9. `interArrivalCv` (coefficient of variation of merged sorted inter-arrival gaps; requires ≥ 3 events)
10. $\ln(1 + \text{pageRank} \cdot V)$ (20-iteration PageRank, damping `0.85`)

### Hyperparameters & Anomaly Formula
- Trees: `NUM_TREES = 100`
- Subsample size: $\psi = \min(256, \text{eligibleCount})$ (non-synthetic entities only)
- Max depth: $\lceil \log_2(\max(2, \psi)) \rceil$
- Average path length normalization:
  $$c(n) = 2 H(n-1) - \frac{2(n-1)}{n}, \qquad H(k) \approx \ln(k) + \gamma, \quad \gamma = 0.5772156649015329$$
- Anomaly score:
  $$s(x) = 2^{-E[h(x)] / c(\psi)} \in [0, 1]$$

### Secondary Signal Gating
To ensure an unsupervised outlier model cannot overwhelm deterministic AML rules or fire on tiny samples, Isolation Forest flagging is gated by **all** of the following:
- `config.enableIsolationForest === true`
- `eligibleCount >= 20` non-synthetic entities (`MIN_ENTITIES_FOR_FLAGGING`)
- `config.isolationForestWeightCap > 0` (default `0.25`, schema-bounded `[0, 0.5]`)
- `s >= thresholdScore` where `thresholdScore` is the `isolationForestQuantile` percentile (default `0.97`, schema-bounded `[0.85, 0.999]`) **and** `s > 0.5`

When flagged, the entity receives a capped weight:

$$w_{\text{IF}} = \min\!\left(w_{\text{cap}},\ w_{\text{cap}} \cdot \operatorname{clamp}_{[0.1,\, 1]}\!\left(\frac{s - s_q}{\max(0.05,\ s_{\max} - s_q)}\right)\right)$$

At default `w_cap = 0.25`, an unsupervised graph anomaly alone can contribute at most **25.00 points** — below `MEDIUM` (`35`) — so it elevates borderline multi-indicator cases and appends `"Unsupervised Graph Anomaly"` to `typologies`, without generating standalone `HIGH`/`CRITICAL` false alarms.

---

## 5. Default Risk Tiers & Sanctions Override

Defined in [`src/core/schema.ts`](../src/core/schema.ts) (`DEFAULT_ENGINE_CONFIG`) and evaluated by `classifyRiskTier`:

| Tier | Default Score Condition | Special Override |
| --- | --- | --- |
| `CRITICAL` | `score >= 85` | Any `R01_SANCTIONS_LIST` or `R02_SANCTIONS_FLAG` hit forces `CRITICAL` |
| `HIGH` | `60 <= score < 85` | — |
| `MEDIUM` | `35 <= score < 60` | — |
| `LOW` | `score < 35` | — |

Custom tier thresholds are validated via Zod (`TierThresholdsSchema`) to enforce `critical > high > medium` within `[1, 100]`. Interactive **What-If Threshold Simulation** ([`whatIf.ts`](../src/core/score/whatIf.ts)) recomputes transaction/entity tier counts and alert rate percentage instantaneously without re-running rules or mutating the baseline result.

---

## 6. Sensitivity Profile Multipliers

Defined in [`src/core/schema.ts`](../src/core/schema.ts) and applied in [`getEffectiveRules()`](../src/core/rules/registry.ts):

| Profile | `weightMultiplier` | `thresholdScale` | `R05 lowerRatio` | Behavioral Effect |
| --- | :---: | :---: | :---: | --- |
| `CONSERVATIVE` | `0.85` | `1.20` | `0.90` | Lowers rule weights by 15%, raises amount/count thresholds by 20% (reduces alert volume) |
| `STANDARD` | `1.00` | `1.00` | `0.85` | Default balanced calibration |
| `AGGRESSIVE` | `1.15` | `0.85` | `0.80` | Boosts rule weights by 15%, lowers amount/count thresholds by 15% (captures borderline patterns) |

Note: `R04`/`R05`/`R06` statutory CTR thresholds (`ctrThresholdUsd`) stay anchored to the jurisdiction value and are **not** scaled by `thresholdScale` (only `R05 lowerRatio` shifts per profile). Effective weights are always clamped to `[0.01, 0.99]`. Count thresholds floor at `4` for `R08`/`R09`/`R10` (`minCount`) and `6` for `R10` (`shortHistoryMinCount`).

---

## 7. Jurisdiction Threshold Matrix

Defined in [`src/core/lists/jurisdictions.ts`](../src/core/lists/jurisdictions.ts) (FX conversions anchored to the `2026-12-01` offline snapshot):

| Jurisdiction ID | Framework | Base Currency | CTR / Cash (`ctrThresholdUsd`) | Travel Rule (`travelRuleUsd`) | High-Value Wire (`highValueWireUsd`) | P2P Single (`p2pSingleThresholdUsd`) | P2P 7d (`p2pWindow7dThresholdUsd`) | Regulatory Citation |
| --- | --- | :---: | ---: | ---: | ---: | ---: | ---: | --- |
| `US_FINCEN` | United States (FinCEN / BSA) | `USD` | `$10,000` | `$3,000` | `$50,000` | `$5,000` | `$15,000` | 31 CFR § 1010.311, § 1010.410(f), 31 U.S.C. § 5324 |
| `EU_AMLD` | European Union (AMLD6 / TFR) | `EUR` | `$10,800` (€10k) | `$1,080` (€1k) | `$54,000` | `$5,400` | `$16,200` | Directive 2015/849, AMLR (EU) 2024/1624, Reg. (EU) 2023/1113 |
| `UK_FCA` | United Kingdom (FCA / MLR 2017) | `GBP` | `$12,700` (£10k) | `$1,270` (£1k) | `$63,500` | `$6,350` | `$19,050` | UK MLR 2017 (SI 2017/692, Reg. 14 & Part 7A), POCA 2002 |
| `FATF_GLOBAL` | FATF Global Recommendations | `USD` | `$10,000` | `$1,000` | `$50,000` | `$5,000` | `$15,000` | FATF Rec. 10 (CDD), Rec. 15 (VA Travel Rule), Rec. 16 |

> **Note:** `travelRuleUsd` is stored in the jurisdiction configuration for reference and compliance context; current `R01`–`R19` rules directly consume `ctrThresholdUsd`, `highValueWireUsd`, `p2pSingleThresholdUsd`, and `p2pWindow7dThresholdUsd`.
