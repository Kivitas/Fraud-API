# Threat Model & Privacy Architecture

This document enumerates Fraud Sentinel's trust boundaries, implemented client-side security controls, supply-chain safeguards, and honest residual risks.

---

## 1. Trust Boundaries & Data Flows

| Boundary | Data Crossing | Exposure | Control |
| --- | --- | --- | --- |
| Local file → Browser / CLI | Raw `.csv`, `.tsv`, `.txt`, `.xlsx` ledgers | Maliciously crafted files (zip bombs, formula cells, `__proto__` headers, legacy BIFF exploits) | Extension check (`.xls` rejected), 100 MB / 200 col / 2M row caps, CVE-free `read-excel-file`, raw-matrix CSV parsing |
| Main UI thread ↔ Web Worker | `ArrayBuffer` (transferred), normalized summary & alerts | Main-thread freeze / memory exhaustion | Dedicated module worker (`engine.worker.ts`) with `cancelScan()` worker termination |
| Browser → External Network | **None** | Accidental CDN font/script load, silent telemetry, SSRF/exfiltration | Self-hosted fonts (`@fontsource/*`), strict `connect-src 'none'` CSP (`public/_headers`), `PerformanceObserver` badge |
| Browser → Local Storage / IndexedDB | Theme (`localStorage`), opt-in session snapshot (`idb-keyval`) | Shared workstation leakage of analyzed ledger data | Session persistence is **opt-in (off by default)**; 1-click full purge via `purgeLocalSessionData()` |
| App → Exported Files (`.csv`, `.xlsx`, `.json`, `.html`) | Alert narratives, wallet labels, analyst notes | Spreadsheet formula execution (CWE-1236) / stored XSS in HTML case pack | `escapeCsvCell()` on CSV & XLSX cells; `escapeHtml()` on HTML reports |
| Upstream Repo → Static Hosting | Bundled JS/CSS + offline screening JSON snapshots | Tampered dependency or corrupted sanctions snapshot | CI runs `--verify` (SHA-256), `lint`, `typecheck`, `test:coverage`, `build`, `npm audit --audit-level=high`; weekly Dependabot |

---

## 2. Implemented Controls

### 2.1 Zero-Egress Enforcement & Content Security Policy
- **Production static headers ([`public/_headers`](../public/_headers)):**
  ```
  Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data: blob:; connect-src 'none'; worker-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'none'; frame-ancestors 'none';
  X-Content-Type-Options: nosniff
  X-Frame-Options: DENY
  Referrer-Policy: no-referrer
  Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()
  Cross-Origin-Opener-Policy: same-origin
  Cross-Origin-Resource-Policy: same-origin
  ```
- **Local development CSP ([`index.html`](../index.html)):** Keeps all external egress blocked while allowing `connect-src 'self' ws://localhost:* ws://127.0.0.1:*` strictly for Vite HMR. **Production hosts MUST apply `public/_headers`** to lock `connect-src` down to `'none'`.
- **Self-hosted assets:** Typography (`@fontsource/lora`, `@fontsource/playfair-display`) and icons (`lucide-react`) bundle locally with zero external font/CDN fetches.
- **Runtime egress audit ([`src/ui/PrivacyBadge.tsx`](../src/ui/PrivacyBadge.tsx)):** Queries `performance.getEntriesByType('resource')` and attaches a live `PerformanceObserver({ type: 'resource' })`. Any URL outside `window.location.origin` (excluding `data:` and `blob:`) increments the warning counter and flips the header badge to an alert state.

### 2.2 Safe Spreadsheet & CSV Ingestion
- **CVE-free `.xlsx` parser:** Replaced legacy SheetJS (`xlsx`) with `read-excel-file/universal-single-thread` (`^9.3.32`) for input and `write-excel-file` (`^4.1.23`) for `.xlsx` export.
- **Legacy `.xls` disabled:** Binary BIFF `.xls` uploads throw an immediate security rejection message directing the user to re-save as `.xlsx` or `.csv`.
- **Resource caps ([`src/core/contracts.ts`](../src/core/contracts.ts)):**
  - `MAX_FILE_SIZE_BYTES`: `100 MB`
  - `MAX_COLUMNS`: `200`
  - `MAX_ROWS`: `2,000,000`
  - Bounded DFS visits in `R12` (`maxVisitsPerEdge = 250`) and bounded link history in `R14` (`64` per node).

### 2.3 Prototype-Pollution Neutralization
- [`parseCsvString()`](../src/core/ingest/fileParser.ts) invokes `Papa.parse(..., { header: false, dynamicTyping: false })` so PapaParse never indexes objects by untrusted header names.
- [`buildSafeHeaders()`](../src/core/ingest/fileParser.ts) drops `__proto__`, `constructor`, and `prototype` columns and emits a warning.
- [`assignSafeRow()`](../src/core/ingest/fileParser.ts) and [`sanitizeObjectKeys()`](../src/core/normalize/csvSanitize.ts) populate objects exclusively via `Object.defineProperty`, preventing prototype setter invocation.
- [`readSafeCell()`](../src/core/normalize/records.ts), [`detectNumberFormat()`](../src/core/ingest/mapper.ts), and [`convertToUsd()`](../src/core/normalize/currency.ts) guard lookups with `Object.hasOwn()` and `isForbiddenKey()`.

### 2.4 Export Injection & XSS Mitigation
- **OWASP CSV Formula Injection ([`escapeCsvCell()`](../src/core/normalize/csvSanitize.ts)):** Prefixes any cell starting with `=`, `+`, `@`, `\t`, `\r` (ignoring leading spaces), or `-` when not matching a safe negative decimal literal (`/^-\d+(\.\d+)?$/`), with a leading single quote (`'`), then applies RFC 4180 quoting. Applied across CSV exports (`exporters.ts`, `cli/fraud-sentinel.ts`) and string cells inside `.xlsx` exports (`exportAlertsXlsx`).
- **HTML Case Report Escaping ([`escapeHtml()`](../src/features/export/exporters.ts)):** Escapes `&`, `<`, `>`, `"`, and `'` on every interpolated address, note, narrative, transaction ID, and metadata string in standalone SAR-support HTML reports. React JSX escaping is used everywhere in the UI with zero `dangerouslySetInnerHTML`.
- **Object URL lifecycle:** Download blobs revoke object URLs via `URL.revokeObjectURL(url)` after triggering download.

### 2.5 Screening-List Integrity & Supply Chain
- [`scripts/update-ofac-list.mjs`](../scripts/update-ofac-list.mjs) `--verify` validates schema, required fields, case-aware uniqueness, `entriesCount`, and canonical SHA-256 digest:
  ```js
  sha256(entries.map((e) => e.address ?? e.addressOrPattern).sort().join('\n'))
  ```
  (UTF-8, standard lexicographic sort, no trailing newline) for all four bundled JSON snapshots: `ofac-sdn-crypto.json`, `mixers.json`, `bridges.json`, and `vasps.json`.
- **CI gate ([`.github/workflows/ci.yml`](../.github/workflows/ci.yml)):** Executes `--verify`, `oxlint`, `tsc --noEmit`, `vitest run --coverage`, `npm run build`, and `npm audit --audit-level=high` on Node 22 LTS with read-only permissions.
- **Automated dependency hygiene:** [`.github/dependabot.yml`](../.github/dependabot.yml) schedules weekly npm and GitHub Actions updates.
- **Weekly OFAC refresh:** [`.github/workflows/update-ofac-list.yml`](../.github/workflows/update-ofac-list.yml) fetches official US Treasury SDN XML, rejects truncated outputs (`< 100` entries), re-verifies hashes and tests, and opens a review PR (never pushes directly to `main`).

### 2.6 Local Persistence Privacy Controls
- Session persistence via `idb-keyval` ([`src/features/storage/sessionStore.ts`](../src/features/storage/sessionStore.ts)) is **disabled by default** (`fraud-sentinel:remember-session` unset/`false`).
- Only when explicitly opted in does the workspace write `AnalysisResult`, config, and analyst dispositions to browser IndexedDB.
- Clicking **Purge Local Data** invokes `purgeLocalSessionData()` (deleting session keys and calling `clear()`) and clears in-worker staged rows (`CLEAR_STAGED`).
- Only the light/dark theme string (`fraud-sentinel:theme`) is persisted automatically in `localStorage`.

---

## 3. Residual Risks & Operational Caveats

1. **Host-side CSP misconfiguration:** Static hosts that do not honor Netlify/Cloudflare `_headers` syntax (e.g., GitHub Pages, S3 without CloudFront response-headers policy) will fall back to the `<meta>` CSP in `index.html`, which permits `ws://localhost:* ws://127.0.0.1:*`. Configure equivalent HTTP response headers on your CDN/reverse proxy.
2. **Inline styles (`'unsafe-inline'` in `style-src`):** Retained for dynamic SVG/virtualizer positioning and CSS custom property ergonomics; scripts remain strictly locked to `'self'`.
3. **Browser extensions & compromised endpoints:** Zero-egress web architecture cannot protect data from malicious browser extensions, OS malware, or shoulder surfing once loaded into local memory.
4. **Offline screening-list staleness:** Bundled snapshots (`ofac-sdn-crypto.json` dated `2026-12-01`, 30 entries; `highRiskCountries.ts` Oct 28–30, 2026 FATF plenary) cover only the snapshot point in time. Regulated entities must refresh lists continuously or integrate licensed screening feeds.
5. **Canonical SHA-256 scope:** The list digest hashes the sorted `address` / `addressOrPattern` identifiers (preserving case). It detects dropped, added, or modified addresses/patterns, while full-file metadata changes (e.g., `entityName`, `notes`, `program`) are tracked by git history and PR review.
6. **Memory exhaustion on extreme `.xlsx` files:** Highly compressed `.xlsx` archives under 100 MB can expand significantly in RAM during XML decompression inside the Web Worker; `cancelScan()` allows analysts to terminate the worker immediately.
7. **Unencrypted IndexedDB when opted in:** Opt-in saved sessions are stored unencrypted in the browser profile's IndexedDB. Do not enable "Remember Session" on shared or unmanaged devices.
8. **Decision-support only:** Fraud Sentinel produces risk indicators requiring qualified human review; it is not certified regulatory compliance software and does not file SARs/CTRs automatically.
