# Security Policy

## Supported Versions

Only the latest release on the default branch receives security fixes and screening-list integrity updates.

| Version | Supported |
| --- | --- |
| `1.0.x` | Yes |
| `< 1.0.0` | No (legacy prototype replaced by v1.0.0) |

## Zero-Egress Security Architecture

Fraud Sentinel is engineered as a **100% client-side, zero-backend AML screening workspace**:

- **Strict CSP enforcement**: Production static deployments MUST serve [`public/_headers`](public/_headers), which sets `connect-src 'none'`, `object-src 'none'`, `form-action 'none'`, `frame-ancestors 'none'`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Cross-Origin-Opener-Policy: same-origin`, and `Cross-Origin-Resource-Policy: same-origin`.
- **Runtime verification**: [`PrivacyBadge.tsx`](src/ui/PrivacyBadge.tsx) monitors resource requests via `PerformanceObserver` and displays live confirmation of external network calls (`0 External Requests · Local Only`).
- **Safe local parsing**: Legacy `.xls` (BIFF) files are rejected; `.xlsx` parsing uses `read-excel-file` instead of vulnerable SheetJS builds; CSV parsing uses `papaparse` in raw matrix mode (`header: false`) to prevent prototype pollution.
- **Bounded ingestion**: Files are capped at 100 MB, 200 columns, and 2,000,000 rows (`src/core/contracts.ts`).
- **Output sanitization**: All CSV/XLSX exports neutralize spreadsheet formulas (`=`, `+`, `@`, `\t`, `\r`, and non-numeric `-`) per OWASP CSV Injection guidance; HTML SAR-support case reports escape all interpolated values; no `dangerouslySetInnerHTML` is used.
- **Offline persistence opt-in**: Session snapshots in IndexedDB (`idb-keyval`) are disabled by default and can be purged in one click via the Storage menu.
- **Supply-chain checks**: CI runs `node scripts/update-ofac-list.mjs --verify`, `npm run lint`, `npm run typecheck`, `npm run test:coverage`, `npm run build`, and `npm audit --audit-level=high` on every push and pull request.

For the full threat analysis and residual risks, see [`docs/threat-model.md`](docs/threat-model.md).

## Reporting a Vulnerability

Please **do not** open public GitHub issues for suspected security vulnerabilities.

Instead, report vulnerabilities privately through one of the following channels:

1. **GitHub Security Advisories (Preferred):** Use the **Security → Report a vulnerability** workflow on [`https://github.com/Kivitas/Fraud-API`](https://github.com/Kivitas/Fraud-API/security/advisories).
2. **Direct details to include:**
   - Affected file path(s), commit SHA, or release version
   - Reproduction steps or minimal sanitized payload (do **not** submit real customer/PII financial ledgers)
   - Security impact assessment (e.g., CSP bypass, XSS in HTML report export, CSV formula injection, prototype pollution, ReDoS / DoS in parser or rules)

### Response Targets

- **Acknowledgement:** within 3 business days
- **Initial triage & severity assessment:** within 7 business days
- **Remediation / advisory timeline:** critical issues prioritized immediately; high/medium issues scheduled for the next patch release with credit if requested.

## Scope Notes

- Out-of-date offline screening snapshots (`ofac-sdn-crypto.json`, `mixers.json`, `bridges.json`, `vasps.json`, `highRiskCountries.ts`) are operational data-freshness limitations documented in [`docs/threat-model.md`](docs/threat-model.md) and refreshed via `.github/workflows/update-ofac-list.yml`, not code vulnerabilities unless integrity verification (`--verify`) can be bypassed.
- Fraud Sentinel is a decision-support compliance screening tool and is **not** certified legal/regulatory compliance software; see the disclaimer in [`README.md`](README.md).
