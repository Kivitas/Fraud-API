# AML Rule Catalogue & Typologies (`R01`–`R19`)

Fraud Sentinel evaluates **19 strictly causal, deterministic AML detection rules** defined in [`src/core/rules/registry.ts`](../src/core/rules/registry.ts) and executed over chronologically sorted transactions `(ts ASC, rawRowNumber ASC)` via [`src/core/rules/runRules.ts`](../src/core/rules/runRules.ts).

> **Causal Guarantee:** No rule ever peeks at future transactions (`tx_j` with `j > i`) and no rule ever reads the ground-truth evaluation column (`tx.label`). Synthetic missing-endpoint placeholders (`anon:*`) are excluded from rolling-window and graph aggregations so blank counterparties cannot form false-positive hub nodes.

## Implementation Modules

| Module | Rules |
| --- | --- |
| [`src/core/rules/screeningRules.ts`](../src/core/rules/screeningRules.ts) | `R01`, `R02`, `R03`, `R19` |
| [`src/core/rules/windowRules.ts`](../src/core/rules/windowRules.ts) | `R04`, `R05`, `R06`, `R07`, `R08`, `R09`, `R10`, `R11`, `R15`, `R18` |
| [`src/core/rules/graphRules.ts`](../src/core/rules/graphRules.ts) | `R12`, `R13`, `R14` |
| [`src/core/rules/fiatRules.ts`](../src/core/rules/fiatRules.ts) | `R16`, `R17` |

Duplicate `(txIdx, ruleId)` hits within a run are deduplicated, keeping the higher effective weight.

---

## Summary Matrix

Weights and thresholds below reflect the `STANDARD` profile under `US_FINCEN` (`weightMultiplier = 1.0`, `thresholdScale = 1.0`). See [`docs/scoring.md`](scoring.md) for `CONSERVATIVE` and `AGGRESSIVE` scaling and jurisdiction overrides.

| Code | Rule ID | Typology | Severity | Default Weight | Primary Window | Regulatory Citation |
| --- | --- | --- | --- | :---: | :---: | --- |
| `R01` | `R01_SANCTIONS_LIST` | Sanctions Evasion | `CRITICAL` | `0.95` | Single tx | OFAC SDN List / 31 CFR 501 |
| `R02` | `R02_SANCTIONS_FLAG` | Sanctions Evasion | `CRITICAL` | `0.90` | Single tx | Declared Sanctions Metadata |
| `R03` | `R03_MIXER_EXPOSURE` | Mixing & Obfuscation | `HIGH` | `0.70` / `0.40` | Single / 72h 2-hop | FATF Virtual Assets Red Flags |
| `R04` | `R04_STRUCT_CASH_AGG` | Structuring | `HIGH` | `0.75` | 24h | 31 CFR 1010.314 / FinCEN |
| `R05` | `R05_STRUCT_NEAR_THRESHOLD` | Structuring | `HIGH` | `0.60` | 7d | FinCEN Structuring Guidance |
| `R06` | `R06_STRUCT_MULTI_DAY` | Structuring | `MEDIUM` | `0.55` | 14d | FinCEN Structuring Ruling |
| `R07` | `R07_PASS_THROUGH` | Pass-Through / Mule | `HIGH` | `0.65` | 48h FIFO | FATF Money Mule / Layering Indicators |
| `R08` | `R08_FAN_OUT` | Fan-Out / Smurfing | `MEDIUM` | `0.40` | 24h | FATF Placement & Layering |
| `R09` | `R09_FAN_IN` | Fan-In / Consolidation | `MEDIUM` | `0.40` | 24h | FATF Integration & Consolidation |
| `R10` | `R10_VELOCITY_SPIKE` | Velocity Anomaly | `MEDIUM` | `0.30` | 24h vs ≥7d baseline | Behavioural Monitoring Standard |
| `R11` | `R11_DORMANT_BURST` | Dormancy Reactivation | `MEDIUM` | `0.35` | ≥90d gap → 7d burst | FATF Account Takeover / Dormancy |
| `R12` | `R12_ROUND_TRIP` | Circular Flow / Wash | `HIGH` | `0.60` | 7d | FATF Layering / Wash Trading |
| `R13` | `R13_CHAIN_HOP` | Chain Hopping | `MEDIUM` | `0.45` | 24h | FATF Virtual Assets Red Flags |
| `R14` | `R14_PEEL_CHAIN` | Peel Chain | `HIGH` | `0.50` | 72h (24h/hop) | Blockchain Forensics Methodology |
| `R15` | `R15_NEW_WALLET_LARGE` | New Wallet Exit | `MEDIUM` | `0.45` | 24h | FATF Virtual Assets Red Flags |
| `R16` | `R16_HV_WIRE_UNVERIFIED` | High-Value Fiat | `HIGH` | `0.45` | Single tx | BSA / Travel Rule Wire Monitoring |
| `R17` | `R17_P2P_HIGH_VALUE` | P2P Abuse | `MEDIUM` | `0.30` | Single / 7d | Consumer Payment App AML Controls |
| `R18` | `R18_ROUND_AMOUNTS` | Structuring | `LOW` | `0.20` | 7d | Behavioural Structuring Indicator |
| `R19` | `R19_HIGH_RISK_JURIS` | Jurisdictional Risk | `MEDIUM` | `0.40` | Single tx | FATF Grey & Black Lists |

---

## Detailed Rule Specifications

### R01 — OFAC Sanctions List Match (`R01_SANCTIONS_LIST`)
- **Typology / Severity / Weight:** Sanctions Evasion · `CRITICAL` · `0.95`
- **Regulatory Source:** OFAC SDN List / 31 CFR 501
- **Time Window:** Point-in-time (single transaction)
- **Trigger Condition:** Exact address match for `tx.from` or `tx.to` against [`src/core/lists/ofac-sdn-crypto.json`](../src/core/lists/ofac-sdn-crypto.json) (version `2026.12.1`, 30 entries). EVM `0x...` addresses are normalized to lowercase before matching; non-EVM addresses (e.g., Bitcoin Base58Check/Bech32) match case-sensitively.
- **Tier Override:** Forces `CRITICAL` risk tier regardless of configured numeric thresholds.
- **Known Limitations / False Positives:** Exact-address matching only; cannot catch addresses designated after the bundled snapshot date (`2026-12-01`) or indirect hops beyond direct counterparties. Note that `DEMO-SENTINEL-001` (`0x99990ofacsanctionedaddress`, program `DEMO_TEST`) is included as a synthetic test fixture unless stripped via `--no-demo-fixture`.

### R02 — Declared Sanctions Exposure (`R02_SANCTIONS_FLAG`)
- **Typology / Severity / Weight:** Sanctions Evasion · `CRITICAL` · `0.90`
- **Regulatory Source:** Declared Sanctions Metadata
- **Time Window:** Point-in-time (single transaction)
- **Trigger Condition:**
  $$\text{tx.declaredSanctioned} = \text{true} \quad \lor \quad \text{tx.counterparty\_type} = \text{'sanctioned'}$$
- **Tier Override:** Forces `CRITICAL` risk tier regardless of configured numeric thresholds.
- **Known Limitations / False Positives:** Depends entirely on upstream provider metadata accuracy.

### R03 — Crypto Mixer / Tumbler Exposure (`R03_MIXER_EXPOSURE`)
- **Typology / Severity / Weight:** Mixing & Obfuscation · `HIGH` · Direct `0.70`, Indirect 2-hop `0.40`
- **Regulatory Source:** FATF Virtual Assets Red Flags
- **Time Window:** Point-in-time (direct) / 72h causal look-back (`indirectWindowHours = 72`)
- **Trigger Condition:**
  - **Direct (weight `0.70`):** `tx.declaredMixer`, `tx.channel === 'mixer'`, `tx.counterparty_type === 'mixer'`, or exact/pattern match on `tx.from`, `tx.to`, or `tx.platform` in [`src/core/lists/mixers.json`](../src/core/lists/mixers.json) (14 entries). Short patterns (≤ 4 chars) enforce word boundaries in [`screening.ts`](../src/core/lists/screening.ts).
  - **Indirect 2-hop (weight `0.40`):** Non-synthetic sender `u` (`tx.fromId !== tx.toId`) previously received funds from a direct mixer transaction `p` with `p.idx < tx.idx` and `tx.ts - p.ts <= 72h`. (Taint is recorded on receipt from a mixer, not when depositing into a mixer contract.)
- **Regulatory Distinction (Tornado Cash, March 2025):** On **2025-03-21**, US Treasury OFAC **delisted Tornado Cash immutable smart contracts**. Accordingly, Tornado Cash pool addresses (`0x12d6…`, `0x47ce…`, `0x910c…`, `0xa160…`) reside in `mixers.json` and trigger **`R03` obfuscation / Enhanced Due Diligence risk**, **not** an automatic `R01` sanctions match. Active OFAC-designated mixing services (such as `Sinbad.io` and `Blender.io`) maintain entries in both `ofac-sdn-crypto.json` (`R01`) and `mixers.json` (`R03`).
- **Known Limitations / False Positives:** Privacy-conscious legitimate users (e.g., CoinJoin via Wasabi/JoinMarket or ZK privacy pools like Railgun) trigger EDD alerts. Indirect taint tracks only 2 hops causally and cannot traverse off-ledger or privacy-coin breaks.

### R04 — Cash Structuring (24h Aggregation) (`R04_STRUCT_CASH_AGG`)
- **Typology / Severity / Weight:** Structuring · `HIGH` · `0.75`
- **Regulatory Source:** 31 CFR 1010.314 / FinCEN (also see 31 U.S.C. § 5324)
- **Time Window:** 24h rolling look-back (`windowHours = 24`)
- **Parameters:** `minTxCount = 2`, `ctrThresholdUsd = jurisdiction.ctrThresholdUsd` (`$10,000` default)
- **Trigger Condition:** For transactions with `tx.channel === 'cash'` and $0 < \text{usd} < C_{\text{CTR}}$, either the non-synthetic sender or (if not already emitted on sender side) the non-synthetic receiver has $k \ge 2$ qualifying transactions in $[t - 24\text{h}, t]$ whose sum satisfies $\sum \text{usd} \ge C_{\text{CTR}}$.
- **Known Limitations / False Positives:** Applies solely to rows mapped to `channel = cash`; misclassified ATM/branch deposits are not aggregated. Cash-intensive retail businesses making legitimate split deposits can trigger alerts.

### R05 — Near-Threshold Structuring (7d) (`R05_STRUCT_NEAR_THRESHOLD`)
- **Typology / Severity / Weight:** Structuring · `HIGH` · `0.60`
- **Regulatory Source:** FinCEN Structuring Guidance
- **Time Window:** 7d rolling look-back (`windowDays = 7`)
- **Parameters:** `minTxCount = 3`, `lowerRatio = 0.85` (`0.90` Conservative, `0.80` Aggressive), `ctrThresholdUsd = jurisdiction.ctrThresholdUsd`
- **Trigger Condition:** Non-synthetic sender executes $k \ge 3$ outbound transactions (any channel) within $[t - 7\text{d}, t]$ each satisfying:
  $$r_{\text{low}} \cdot C_{\text{CTR}} \le \text{usd} < C_{\text{CTR}}$$
  Under `STANDARD` / `US_FINCEN`, each leg is in $[\$8,500, \$10,000)$.
- **Known Limitations / False Positives:** Recurring vendor retainers, invoices, or lease payments intentionally capped below `$10,000` (e.g., internal approval limits) trigger false positives.

### R06 — Multi-Day Sub-CTR Structuring (14d) (`R06_STRUCT_MULTI_DAY`)
- **Typology / Severity / Weight:** Structuring · `MEDIUM` · `0.55`
- **Regulatory Source:** FinCEN Structuring Ruling
- **Time Window:** 14d rolling look-back (`windowDays = 14`), bucketed by UTC calendar day (`Math.floor(ts / 86_400_000)`)
- **Parameters:** `minDistinctDays = 4`, `dailyLowerRatio = 0.5`, `cumulativeCtrMultiplier = 2`, `ctrThresholdUsd = jurisdiction.ctrThresholdUsd`
- **Eligible Channels:** `cash`, `transfer`, `ach`, `wire`, `p2p`
- **Trigger Condition:** Each qualifying transaction satisfies $0 < \text{usd} < C_{\text{CTR}}$. When the current UTC day's sum $D_{\text{curr}}$ satisfies $0.5\,C_{\text{CTR}} \le D_{\text{curr}} < C_{\text{CTR}}$, count distinct UTC days in $[t - 14\text{d}, t]$ with $0.5\,C_{\text{CTR}} \le D_d < C_{\text{CTR}}$. Fires if qualifying days $\ge 4$ **and** their cumulative sum $\ge 2\,C_{\text{CTR}}$ (`$20,000` under `US_FINCEN`).
- **Known Limitations / False Positives:** UTC day boundaries split evening/morning local activity; businesses with steady daily sub-`$10k` deposits or automated payroll batches trigger alerts (observed in our `normalCount=2000` synthetic benchmark).

### R07 — Rapid Pass-Through (Mule Flow) (`R07_PASS_THROUGH`)
- **Typology / Severity / Weight:** Pass-Through / Mule · `HIGH` · `0.65`
- **Regulatory Source:** FATF Money Mule / Layering Indicators
- **Time Window:** 48h causal FIFO lot queue (`windowHours = 48`)
- **Parameters:** `minMatchedInUsd = 5000` (scaled), `minOutRatio = 0.8`
- **Trigger Condition:** Each non-synthetic entity maintains a FIFO queue of prior inflow lots (ignoring self-transfers `fromId === toId`). On an outbound transfer, funds consume prior active lots inside $[t - 48\text{h}, t]$ oldest-first. Fires if the sum of active lots with matched outflow satisfies $\text{matchedInUsd} \ge 5,000$ **and** $\text{matchedOutUsd} / \text{matchedInUsd} \ge 0.80$.
- **Known Limitations / False Positives:** Payment processors, escrow clearing accounts, exchange hot wallets, and corporate treasury sweep accounts naturally exhibit high pass-through ratios.

### R08 — Fan-Out Disbursement (`R08_FAN_OUT`)
- **Typology / Severity / Weight:** Fan-Out / Smurfing · `MEDIUM` · `0.40`
- **Regulatory Source:** FATF Placement & Layering
- **Time Window:** 24h rolling look-back (`windowHours = 24`)
- **Parameters:** `minDistinctReceivers = 5` (scaled, floor `4`), `minWindowUsd = 10000` (scaled)
- **Trigger Condition:** Non-synthetic sender transfers funds to $\ge 5$ distinct non-synthetic receivers (excluding self-transfers) within $[t - 24\text{h}, t]$ totaling $\ge \$10,000$.
- **Known Limitations / False Positives:** Payroll disbursement accounts, vendor AP desks, airdrop contracts, and merchant payout wallets produce frequent benign fan-out spikes.

### R09 — Fan-In Consolidation (`R09_FAN_IN`)
- **Typology / Severity / Weight:** Fan-In / Consolidation · `MEDIUM` · `0.40`
- **Regulatory Source:** FATF Integration & Consolidation
- **Time Window:** 24h rolling look-back (`windowHours = 24`)
- **Parameters:** `minDistinctSenders = 5` (scaled, floor `4`), `minWindowUsd = 10000` (scaled)
- **Trigger Condition:** Non-synthetic receiver collects funds from $\ge 5$ distinct non-synthetic senders (excluding self-transfers) within $[t - 24\text{h}, t]$ totaling $\ge \$10,000$.
- **Known Limitations / False Positives:** Exchange omnibus deposit addresses, e-commerce merchants, utilities, and fundraising accounts regularly trigger fan-in.

### R10 — Transaction Velocity Spike (`R10_VELOCITY_SPIKE`)
- **Typology / Severity / Weight:** Velocity Anomaly · `MEDIUM` · `0.30`
- **Regulatory Source:** Behavioural Monitoring Standard
- **Time Window:** 24h rolling outbound count vs. prior daily history (`windowHours = 24`)
- **Parameters:** `minPriorDays = 7`, `minCount = 6` (scaled, floor `4`), `madMultiplier = 4`, `shortHistoryMinCount = 10` (scaled, floor `6`)
- **Trigger Condition:**
  - If prior span $\ge 7$ days: computes weighted median and MAD of daily outbound counts (including zero-activity days) strictly prior to $t - 24\text{h}$. Fires when $\text{count}_{24\text{h}} > \max(\text{minCount},\ \text{median} + 4 \cdot \text{MAD})$.
  - If prior span $< 7$ days: fires when $\text{count}_{24\text{h}} \ge \text{shortHistoryMinCount}$.
- **Known Limitations / False Positives:** Automated API workflows, month-end batch settlements, and promotional bursts deviate from steady-state daily medians.

### R11 — Dormant Account Reactivation Burst (`R11_DORMANT_BURST`)
- **Typology / Severity / Weight:** Dormancy Reactivation · `MEDIUM` · `0.35`
- **Regulatory Source:** FATF Account Takeover / Dormancy
- **Time Window:** Gap $\ge 90$ days (`dormantDays = 90`), followed by 7d burst (`burstWindowDays = 7`)
- **Parameters:** `minBurstUsd = 25000` (scaled)
- **Trigger Condition:** Non-synthetic entity with prior observed activity experiences an inactivity gap $\ge 90$ days and then accumulates $\ge \$25,000$ in combined inbound/outbound volume within 7 days of reactivation.
- **Known Limitations / False Positives:** Requires ledgers spanning at least 90 days; shorter exports cannot trigger `R11`. Seasonal, escrow, or real-estate accounts reactivating after long holds create benign alerts.

### R12 — Directed Round-Trip Cycle (`R12_ROUND_TRIP`)
- **Typology / Severity / Weight:** Circular Flow / Wash · `HIGH` · `0.60`
- **Regulatory Source:** FATF Layering / Wash Trading
- **Time Window:** 7d (`windowDays = 7`)
- **Parameters:** `minCycleLen = 2`, `maxCycleLen = 5`, `minReturnRatio = 0.7`, `minCycleUsd = 5000` (scaled), `maxVisitsPerEdge = 250`
- **Trigger Condition:** Strictly causal iterative DFS (prior edges appended **after** checking the candidate edge `u -> v`) searches for a time-respecting directed simple cycle $v \to \dots \to u \to v$ of length 2 to 5 completed within 7 days, where every leg satisfies monotonic timestamp/index ordering and:
  $$\text{leg}_k \ge \max(\text{minCycleUsd},\ 0.70 \cdot \text{leg}_1), \qquad \text{usd}_{u \to v} \ge \text{minCycleUsd}, \qquad \frac{\text{bottleneckUsd}}{\text{leg}_1} \ge 0.70$$
- **Known Limitations / False Positives:** Search is strictly bounded to `maxVisitsPerEdge = 250` DFS visits per candidate transaction to prevent blow-up on dense hubs; when exceeded, a notice is emitted in `summary.truncationWarnings`. Legitimate bilateral liquidity rebalancing or refunds may form 2-cycles.

### R13 — Cross-Chain Bridge Hop (`R13_CHAIN_HOP`)
- **Typology / Severity / Weight:** Chain Hopping · `MEDIUM` · `0.45`
- **Regulatory Source:** FATF Virtual Assets Red Flags
- **Time Window:** 24h (`windowHours = 24`)
- **Parameters:** `minBridgeInUsd = 15000` (scaled), `minForwardRatio = 0.75`
- **Trigger Condition:** Non-synthetic entity (not itself a bridge contract) receives $\ge \$15,000$ via `channel === 'bridge'` or a known bridge address/platform in [`src/core/lists/bridges.json`](../src/core/lists/bridges.json) (16 entries), then forwards $\ge 75\%$ of that receipt via `bridge` or `swap` within 24 hours.
- **Known Limitations / False Positives:** Cross-chain arbitrageurs, market makers, and DeFi yield routers frequently bridge and swap rapidly for legitimate purposes.

### R14 — Crypto Peel Chain (`R14_PEEL_CHAIN`)
- **Typology / Severity / Weight:** Peel Chain · `HIGH` · `0.50`
- **Regulatory Source:** Blockchain Forensics Methodology
- **Time Window:** Total chain $\le 72$h (`windowHours = 72`), max per-hop gap $\le 24$h (`hopMaxHours = 24`)
- **Parameters:** `minHops = 4`, `minAmountUsd = 10000` (scaled), `minForwardRatio = 0.85`, `maxForwardRatio = 0.99`
- **Trigger Condition:** Causal simple directed path of $\ge 4$ consecutive hops where each preceding hop carries $\ge \$10,000$ and each subsequent hop forwards 85%–99% of the prior hop (implying a 1%–15% peel) within 24 hours of the previous hop and 72 hours of chain start. Smaller companion peel outputs (`< 0.5 * minAmountUsd`) from chain nodes are attached as supporting evidence when present. Per-node link/peel history is capped at 64 entries.
- **Known Limitations / False Positives:** On account-based ledgers lacking UTXO change metadata, sequential treasury sweeps or OTC relay transfers can mimic peel ratios.

### R15 — New Wallet Large Rapid Exit (`R15_NEW_WALLET_LARGE`)
- **Typology / Severity / Weight:** New Wallet Exit · `MEDIUM` · `0.45`
- **Regulatory Source:** FATF Virtual Assets Red Flags
- **Time Window:** 24h (`windowHours = 24`)
- **Parameters:** `minFirstInUsd = 50000` (scaled), `minOutRatio = 0.8`
- **Trigger Condition:** A non-synthetic entity whose very first observed ledger transaction is an inbound receipt $\ge \$50,000$ subsequently emits cumulative outbound transfers totaling $\ge 80\%$ of that first receipt within 24 hours.
- **Known Limitations / False Positives:** An entity appearing "new" in a narrow date-sliced CSV may be an established wallet with prior history outside the export window.

### R16 — High-Value Wire to Unverified Party (`R16_HV_WIRE_UNVERIFIED`)
- **Typology / Severity / Weight:** High-Value Fiat · `HIGH` · `0.45`
- **Regulatory Source:** BSA / Travel Rule Wire Monitoring
- **Time Window:** Point-in-time (single transaction)
- **Parameters:** `minWireUsd = jurisdiction.highValueWireUsd` (scaled; `$50,000` under `US_FINCEN` / `FATF_GLOBAL`)
- **Trigger Condition:** `tx.channel === 'wire'`, $\text{usd} \ge \text{minWireUsd}$, and `tx.counterparty_type` is `'individual'` or `'unknown'`.
- **Known Limitations / False Positives:** Real-estate closings, private wealth settlements, legal escrows, and executive bonuses frequently send high-value wires to individuals (modeled explicitly as a hard-negative false positive in `generateDemoLedger` when `includeGroundTruthLabels: true`).

### R17 — High-Value P2P Transfer (`R17_P2P_HIGH_VALUE`)
- **Typology / Severity / Weight:** P2P Abuse · `MEDIUM` · `0.30`
- **Regulatory Source:** Consumer Payment App AML Controls
- **Time Window:** Single transaction or 7d rolling sender window (`windowDays = 7`)
- **Parameters:** Overridden by `getEffectiveRules()` from the active jurisdiction: `US_FINCEN` & `FATF_GLOBAL` default to `singleThresholdUsd = 5000` and `window7dThresholdUsd = 15000` (scaled). Note that the static base value `10000` in `DEFAULT_RULES` is always replaced by `jurisdiction.p2pWindow7dThresholdUsd * thresholdScale` during execution.
- **Trigger Condition:** `tx.channel === 'p2p' || tx.platform_type === 'payment_app'`, and either single transfer $\ge \text{singleThresholdUsd}$ or non-synthetic sender's 7d rolling P2P sum $\ge \text{window7dThresholdUsd}$.
- **Known Limitations / False Positives:** High-value rent payments, shared household expenses, or family remittances on consumer apps may exceed default limits without illicit intent.

### R18 — Repeated Round-Amount Transfers (`R18_ROUND_AMOUNTS`)
- **Typology / Severity / Weight:** Structuring · `LOW` · `0.20`
- **Regulatory Source:** Behavioural Structuring Indicator
- **Time Window:** 7d rolling look-back (`windowDays = 7`)
- **Parameters:** `minTxCount = 3`, `minSingleUsd = 2000`, `modulus = 1000`, `minWindowUsd = 20000` (scaled)
- **Trigger Condition:** Non-synthetic sender executes $\ge 3$ outbound transfers in $[t - 7\text{d}, t]$, each $\ge \$2,000$ and an exact integer multiple of `$1,000` (`Math.abs(usd - Math.round(usd)) < 1e-6 && rounded % 1000 === 0`), totaling $\ge \$20,000$.
- **Known Limitations / False Positives:** Fixed consulting retainers, loan repayments, and crypto OTC block settlements commonly use exact round-thousand amounts.

### R19 — High-Risk Jurisdiction Exposure (`R19_HIGH_RISK_JURIS`)
- **Typology / Severity / Weight:** Jurisdictional Risk · `MEDIUM` · `0.40`
- **Regulatory Source:** FATF Grey & Black Lists
- **Time Window:** Point-in-time (single transaction)
- **Parameters:** `minUsd = 1000` (scaled; unpriced rows with a matching country also trigger)
- **Trigger Condition:** `tx.country` matches an ISO-2 code or normalized country-name alias in [`src/core/lists/highRiskCountries.ts`](../src/core/lists/highRiskCountries.ts) (28–30 Oct 2026 FATF plenary snapshot: **3** Call-for-Action jurisdictions — `KP`, `IR`, `MM` — and **18** Increased Monitoring jurisdictions — `AO`, `BO`, `BA`, `CM`, `HT`, `IQ`, `KE`, `KW`, `LA`, `LB`, `NP`, `PG`, `SS`, `SY`, `VE`, `VN`, `VG`, `YE`; **21** total), and `tx.isUnpriced || tx.effectiveUsd >= minUsd`.
- **Known Limitations / False Positives:** Country-level indicator only; does not establish beneficial ownership, licensing exemptions, or transaction purpose. Requires periodic updates after each FATF plenary.
