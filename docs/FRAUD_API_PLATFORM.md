# Fraud API Platform Documentation

## Product intent

Fraud API is an API-first blockchain AML and fraud-risk bridge. It is meant to be embedded into partner systems, transaction orchestration, exchange controls, and compliance workflows. The service should be consumed in code through the `fraud.*` service facade inside the application and through HTTP by external clients.

## Internal service facade

The internal application boundary is exposed in [src/fraud.py](C:/Users/Sirisha%20Rajana/Desktop/New%20folder/Fraud%20API/src/fraud.py).

Primary methods:

- `fraud.check(request, idempotency_key=None)`
- `fraud.screen(request)`
- `fraud.compare(request)`
- `fraud.plans()`
- `fraud.pricing(request)`
- `fraud.feature_catalog()`
- `fraud.usage_summary()`
- `fraud.rules_summary()`
- `fraud.security_capabilities()`

This keeps transport concerns out of the business logic and gives the codebase a stable product API even if the HTTP layer changes later.

## External HTTP surface

### Analysis

- `POST /analyze`
- `POST /screen`
- `POST /compare`
- `POST /analyze/batch`
- `GET /analyze/batch/{job_id}`
- `GET /analysis/{analysis_id}`

### Rules and platform

- `GET /rules`
- `GET /rules/{version}`
- `GET /security/capabilities`

### Pricing scaffold

- `GET /pricing/plans`
- `POST /pricing/quote`

### Platform and SDK surface

- `GET /catalog/features`
- `GET /usage/summary`
- `src/client.py` for Python sync and async callers

## Authentication

Two request authentication methods are supported:

1. `X-API-Key`
2. `Authorization: Bearer <token>`

Both are checked in constant time. This gives a simple path for server-to-server API-key clients and a second path for tokenized gateway-based integrations.

## Request protection and operational controls

- Fixed-window rate limiting
- Idempotency keys on `POST /analyze`
- Request correlation IDs
- Persistent SQLite-backed audit and batch state
- Security headers on all responses
- Public ruleset introspection

## Precision design

The deterministic analyzer uses:

- Chain-aware profiles
- Counterparty labeling and confidence
- Bridge-aware pattern detection
- Screening mode vs full analysis mode
- Configurable trace depth and analysis profile
- False-positive discounting for known services such as exchanges and bridges

## Pricing scaffold

Pricing is intentionally non-final. The current code provides:

- Draft plan catalog
- Quote estimator
- Upgrade path for future metering and billing integration

The pricing layer should later plug into:

- Metered usage events
- Contract tier overrides
- Premium intelligence data add-ons
- Enterprise support SKUs

## Future-proofing roadmap

The service currently exposes post-quantum readiness metadata rather than full PQ cryptography. This is deliberate. The right near-term goal for this product is crypto agility, not fake implementation theater.

Planned roadmap areas:

- Hardware-backed key management
- HMAC request signing for high-assurance partner integrations
- Long-term signed audit artifacts
- Post-quantum key exchange adoption such as `ML-KEM-768`
- Post-quantum signature adoption such as `ML-DSA-65`
- Pluggable external intelligence providers
- Redis or database-backed distributed rate limiting
- Full billing/metering subsystem
- OpenAPI-generated SDKs

## Known implementation notes

- SQLite is appropriate for local and early production deployment, but high-concurrency multi-instance deployments should move batch and audit persistence to Postgres.
- Current auth supports two methods, but not yet tenant scoping or RBAC.
- Pricing endpoints are scaffolding only and should not be treated as commercial truth.
