# Data Contract & Normalization Specification

Fraud Sentinel ingests `.csv`, `.tsv`, `.txt`, and `.xlsx` transaction ledgers completely offline (legacy `.xls` BIFF files are rejected for security). Parsing and normalization live in:
- [`src/core/ingest/fileParser.ts`](../src/core/ingest/fileParser.ts)
- [`src/core/ingest/mapper.ts`](../src/core/ingest/mapper.ts)
- [`src/core/normalize/records.ts`](../src/core/normalize/records.ts)
- [`src/core/normalize/amount.ts`](../src/core/normalize/amount.ts)
- [`src/core/normalize/time.ts`](../src/core/normalize/time.ts)
- [`src/core/normalize/address.ts`](../src/core/normalize/address.ts)
- [`src/core/normalize/currency.ts`](../src/core/normalize/currency.ts)
- [`src/core/contracts.ts`](../src/core/contracts.ts)

## Hard Ingestion Limits

| Limit Constant | Value | Enforcement Point |
| --- | ---: | --- |
| `MAX_FILE_SIZE_BYTES` | `104,857,600` (100 MB) | `parseUploadedBuffer()` |
| `MAX_COLUMNS` | `200` | `buildSafeHeaders()` |
| `MAX_ROWS` | `2,000,000` | `rowsFromMatrix()` & `normalizeRecords()` |

Header keys matching `__proto__`, `constructor`, or `prototype` are stripped during ingestion, and rows are constructed with `Object.defineProperty` (raw matrix parsing via `Papa.parse(..., { header: false })`). Duplicate headers receive deterministic `_2`, `_3`, … suffixes.

---

## Canonical Fields & Auto-Mapped Header Aliases

[`autoDetectColumnMapping()`](../src/core/ingest/mapper.ts) normalizes header names (lowercase, non-alphanumeric collapsed to `_`) and matches aliases in priority order, with a prefix/suffix fallback (`alias_`, `_alias`) only for aliases ≥ 5 characters.

| Canonical Field | Required? | Recognized Header Aliases (priority order) | Fallback / Handling |
| --- | :---: | --- | --- |
| `tx_id` | No | `tx_id`, `txid`, `tx_hash`, `transaction_id`, `transaction_hash`, `hash`, `reference`, `ref_id`, `ref`, `id` | Defaults to `row-<rawRowNumber>`; duplicates counted in `quality.duplicateTxIds` |
| `ts` | **Yes** | `timestamp`, `ts`, `datetime`, `date_time`, `block_time`, `block_timestamp`, `tx_time`, `created_at`, `trans_date`, `date`, `time` | Row rejected if missing/invalid/out-of-range |
| `from` | Recommended | `from_address`, `from_addr`, `sender_address`, `source_address`, `from_account`, `debit_account`, `from`, `sender`, `originator`, `source`, `payer`, `src` | Missing/sentinel → unique `anon:from:<rawRowNumber>` |
| `to` | Recommended | `to_address`, `to_addr`, `receiver_address`, `recipient_address`, `dest_address`, `destination_address`, `to_account`, `credit_account`, `to`, `receiver`, `recipient`, `beneficiary`, `destination`, `payee`, `dst` | Missing/sentinel → unique `anon:to:<rawRowNumber>` |
| `amount_usd` | One of `amount` or `amount_usd` | `amount_usd`, `usd_value`, `value_usd`, `usd_amount`, `amount_in_usd`, `fiat_value_usd`, `usd` | Used directly when finite & `> 0`; if no `amount` col exists, also maps to `amount` |
| `amount` | One of `amount` or `amount_usd` | `amount`, `value`, `qty`, `quantity`, `tx_amount`, `tx_value`, `volume`, `sum` | Row rejected if non-numeric or `<= 0` |
| `currency` | No | `token`, `token_symbol`, `currency`, `asset`, `ccy`, `coin`, `symbol`, `denomination` | Defaults to `defaultCurrency` (`USD`) |
| `channel` | No | `contract_interaction_type`, `interaction_type`, `interaction`, `channel`, `payment_method`, `method`, `tx_type`, `transaction_type`, `rail`, `medium`, `type` | Normalized to `cash`, `wire`, `ach`, `card`, `p2p`, `transfer`, `swap`, `bridge`, `mixer`, `defi`, `other` |
| `platform_type` | No | `platform_type`, `service_type`, `venue_type`, `institution_type`, `entity_type` | Free trimmed string (e.g., `payment_app` triggers `R17`) |
| `platform` | No | `platform`, `exchange`, `service`, `provider`, `protocol`, `institution`, `venue`, `app` | Checked against `mixers.json` / `bridges.json` pattern lists |
| `counterparty_type` | No | `counterparty_type`, `recipient_type`, `beneficiary_type`, `cp_type` | Normalized to `individual`, `institution`, `merchant`, `exchange`, `mixer`, `bridge`, `defi_protocol`, `sanctioned`, `unknown` |
| `country` | No | `country`, `jurisdiction`, `country_code`, `iso_country`, `beneficiary_country`, `geo`, `location` | Matched case-insensitively against `HIGH_RISK_COUNTRIES` (`R19`) |
| `direction` | No | `direction`, `flow_direction`, `flow`, `dir`, `side` | Normalized to `in`, `out`, `internal`, `unknown` |
| `is_sanctioned` | No | `is_sanctioned`, `sanctioned`, `sanction_flag`, `ofac_hit`, `ofac_flag` | Boolean (`1`, `true`, `yes`, `y`) → `R02` |
| `is_mixer` | No | `is_mixer`, `mixer`, `mixer_flag`, `uses_mixer`, `obfuscated` | Boolean (`1`, `true`, `yes`, `y`) → `R03` |
| `label` | No | `label`, `is_fraud`, `is_laundering`, `ground_truth`, `fraud_label`, `suspicious_label`, `fraud`, `target` | **Strictly isolated** for `evaluation.ts` only; never read by rules or ML |

---

## Number Parsing (`AUTO` / `US` / `EU`)

[`parseAmount()`](../src/core/normalize/amount.ts) strips Unicode thin/non-breaking spaces (`\u00A0`, `\u2007`, `\u202F`, `\u2009`, `\u200A`), Unicode minus (`\u2212`), currency symbols (`$`, `€`, `£`, `¥`, `₹`, `₿`, etc.), and common fiat/crypto ticker prefixes or suffixes. Accounting parentheses such as `(1,200.50)` parse as negative numbers (and are subsequently rejected because transactions require `amount > 0`).

| Mode | Examples Accepted | Separator Rule |
| --- | --- | --- |
| `US` | `1,234.56`, `9,500`, `.75`, `1e4` | `,` thousands grouping, `.` decimal separator |
| `EU` | `1.234,56`, `1.000.000`, `,75`, `1 234,56` | `.` or space thousands grouping, `,` decimal separator |
| `AUTO` | Both US & EU formats | When both `,` and `.` appear, last separator is decimal. A single `,` followed by exactly 3 digits (`1..3` digits before `,`, e.g. `9,500`) is treated as thousands grouping; otherwise `,` is decimal. Sample auto-detection scans up to 200 rows. |

Malformed strings (e.g., `"1,2,3.4.5"`, conflicting signs like `"-$-100"`, trailing signs) return `null` and reject the row.

---

## Supported Timestamp Formats

[`parseTimestampMs()`](../src/core/normalize/time.ts) enforces valid calendar dates within **`[1990-01-01T00:00:00Z, 2100-01-01T00:00:00Z]`** and **never falls back to `Date.now()`**.

| Format | Accepted Range / Pattern | Notes |
| --- | --- | --- |
| ISO-8601 / SQL Datetime | `YYYY-MM-DD`, `YYYY/MM/DD`, optional `T`/` ` `HH:mm[:ss[.SSS…]]`, optional `Z` or `±HH[:]mm` | Strict calendar validation (rejects Feb 30, month 13, hour 24) |
| Unix epoch (ms) | `1_000_000_000_000` to `4_000_000_000_000` | ~2001-09-09 to 2096-10-02 |
| Unix epoch (seconds) | `1_000_000_000` to `4_000_000_000` | Multiplied by `1000` |
| Excel 1900 serial date | `25569` to `73050` | Converted via `(n - 25569) * 86_400_000` (1970-01-01 to 2099-12-31) |
| JS `Date` instance | Passed from `.xlsx` cell parser | Range-checked |

Valid transactions are sorted strictly chronologically by `(ts ASC, rawRowNumber ASC)` before building the CSR adjacency index.

---

## Address Normalization & Synthetic `anon:` Isolation

[`normalizeAddress()`](../src/core/normalize/address.ts) prevents two classic AML data-corruption bugs:
1. **EVM Case Splitting:** Strings matching `/^0x[0-9a-fA-F]{6,}$/` are lowercased so mixed-case EIP-55 checksummed addresses (`0xAbC…`) and lowercase addresses (`0xabc…`) merge into the same entity node. Non-EVM addresses (e.g., Base58Check Bitcoin) preserve case.
2. **Placeholder Hub Collapse:** Empty strings and sentinels (`unknown`, `null`, `n/a`, `na`, `none`, `nil`, `undefined`, `-`, `anon`, `anonymous`) are replaced with a unique per-row endpoint ID:
   - `anon:from:<rawRowNumber>`
   - `anon:to:<rawRowNumber>`

Entities flagged `isSyntheticEntity[e] === 1` are excluded from rolling-window aggregations (`R04`–`R15`, `R17`–`R18`), Isolation Forest training/scoring, and entity alerts unless they carry a direct rule hit (such as `R01`/`R02`/`R03`/`R19`).

---

## Ground-Truth Label Values

When a `label` column is mapped, `parseGroundTruthLabel()` accepts:
- Positive (`1`): `1`, `true`, `fraud`, `laundering`, `illicit`, `positive`, `suspicious`
- Negative (`0`): `0`, `false`, `legit`, `legitimate`, `normal`, `licit`, `negative`, `clean`
- Unlabelled (`null`): blank or any unrecognized value

---

## Dated Offline FX Snapshot (`2026-12-01`)

Defined in [`src/core/normalize/currency.ts`](../src/core/normalize/currency.ts) (`FX_SNAPSHOT_DATE = '2026-12-01'`). Explicit `amount_usd` values always take precedence. **Unknown tokens/currencies are NEVER assumed 1:1 USD** — they are marked `isUnpriced: true`, assigned `amount_usd: null` and `effectiveUsd: 0`, and recorded in `quality.unpricedCurrencies`.

Callers may supply `config.fxRates` to override or extend entries per currency code.

| Category | Currency | USD per 1 Unit |
| --- | :---: | ---: |
| Major Fiat | `USD` | `1` |
| Major Fiat | `EUR` | `1.08` |
| Major Fiat | `GBP` | `1.27` |
| Major Fiat | `CHF` | `1.13` |
| Major Fiat | `JPY` | `0.0067` |
| Major Fiat | `CAD` | `0.72` |
| Major Fiat | `AUD` | `0.65` |
| Major Fiat | `SGD` | `0.75` |
| Major Fiat | `AED` | `0.2723` |
| Major Fiat | `INR` | `0.0119` |
| Stablecoins | `USDC`, `USDT`, `DAI`, `PYUSD` | `1` |
| Major Crypto | `BTC`, `WBTC` | `96,500` |
| Major Crypto | `ETH`, `WETH` | `3,550` |
| Major Crypto | `SOL` | `215` |
| Major Crypto | `BNB` | `640` |
| Major Crypto | `XMR` | `195` |
| Major Crypto | `TRX` | `0.28` |

---

## Data Quality Score Formula

Computed in [`normalizeRecords()`](../src/core/normalize/records.ts) (`0` if `totalRawRows === 0` or `validRows === 0`):

$$\text{rejectedPenalty} = \min\!\left(40,\ \frac{\text{rejectedRowsCount}}{\text{totalRawRows}} \cdot 60\right)$$

$$\text{unpricedPenalty} = \min\!\left(25,\ \frac{\text{unpricedRowsCount}}{\text{validRows}} \cdot 35\right)$$

$$\text{anonPenalty} = \min\!\left(20,\ \frac{\text{syntheticAnonEndpoints}}{2 \cdot \text{validRows}} \cdot 40\right)$$

$$\text{dupPenalty} = \min\!\left(15,\ \frac{\text{duplicateTxIds}}{\text{validRows}} \cdot 30\right)$$

$$\text{qualityScore} = \operatorname{clamp}_{[0,\, 100]}\!\Big(\operatorname{round}\!\big(100 - \text{rejectedPenalty} - \text{unpricedPenalty} - \text{anonPenalty} - \text{dupPenalty}\big)\Big)$$

Up to 50 rejected rows (with up to 8 preview columns, 100 chars each) are retained in `quality.rejectedRowsSample`.
