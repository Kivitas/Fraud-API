# Fraud API Documentation

## Overview

Fraud API is a FastAPI-based blockchain AML and fraud-screening service. It is an API product, not a UI app. You send wallet analysis requests and receive deterministic, explainable screening or analysis results.

Core capabilities:

- full wallet analysis
- fast screening decisions
- wallet comparison
- batch processing
- stored analysis retrieval
- ruleset introspection
- synthetic detector calibration and training artifacts

## Requirements

- Python 3.11 or newer
- `pip`
- optional: Docker

## Installation

### Local Python install

1. Clone the repository.
2. Create a virtual environment.
3. Install dependencies.
4. Copy `.env.example` to `.env`.
5. Start the API.

Example:

```bash
git clone <your-repo-url>
cd "Fraud API"
python -m venv .venv
. .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env
uvicorn main:app --host 0.0.0.0 --port 8000
```

Windows PowerShell:

```powershell
git clone <your-repo-url>
cd "Fraud API"
python -m venv .venv
.venv\Scripts\Activate.ps1
pip install -r requirements.txt
Copy-Item .env.example .env
uvicorn main:app --host 0.0.0.0 --port 8000
```

### Docker install

Build and run:

```bash
docker build -t fraud-api .
docker run --rm -p 8000:8000 fraud-api
```

## Configuration

Main environment variables:

- `ANALYSIS_MODE`: `deterministic` or `anthropic`
- `ANTHROPIC_API_KEY`: optional LLM fallback key
- `AUTH_REQUIRED`: whether protected endpoints require auth
- `API_KEYS`: comma-separated API keys
- `BEARER_TOKENS`: comma-separated bearer tokens
- `RATE_LIMIT_ENABLED`: enable request throttling
- `RATE_LIMIT_REQUESTS`: max requests per window
- `RATE_LIMIT_WINDOW_SECONDS`: window size
- `DATABASE_PATH`: SQLite database path
- `PROJECT_ROOT`: repo root override
- `PROMPTS_DIR`: prompt directory
- `PROMPT_TEMPLATE_PATH`: prompt template path
- `TRAINING_DIR`: training artifact directory
- `SYNTHETIC_DATASET_CSV_PATH`: synthetic CSV export path
- `SYNTHETIC_DATASET_XLSX_PATH`: synthetic Excel export path
- `SYNTHETIC_MODEL_PATH`: synthetic calibration model path

## Running the API

Start locally:

```bash
uvicorn main:app --host 0.0.0.0 --port 8000
```

If docs are enabled, OpenAPI docs are available at:

- `http://localhost:8000/docs`
- `http://localhost:8000/redoc`

## Authentication

Supported request auth methods:

- `X-API-Key`
- `Authorization: Bearer <token>`

Example:

```bash
curl -X POST "http://localhost:8000/analyze" \
  -H "Content-Type: application/json" \
  -H "X-API-Key: your-key" \
  -d @request.json
```

## Main endpoints

### `POST /analyze`

Runs the full deterministic analysis pipeline.

### `POST /screen`

Runs a faster screening-oriented check and returns `allow`, `review`, or `block`.

### `POST /compare`

Compares multiple wallets and returns shared counterparties and common alerts.

### `POST /analyze/batch`

Queues batch analysis requests.

### `GET /analyze/batch/{job_id}`

Fetches batch job state.

### `GET /analysis/{analysis_id}`

Returns a previously stored analysis.

### `GET /rules`

Returns active ruleset metadata.

### `GET /security/capabilities`

Returns auth, security, and crypto-readiness metadata.

## Example request

```json
{
  "wallet_address": "0xABCDEF1234567890ABCDEF1234567890ABCDEF12",
  "blockchain": "ethereum",
  "wallet_metadata": {
    "first_seen": "2024-01-01T00:00:00Z",
    "last_seen": "2024-06-01T00:00:00Z",
    "total_tx_count": 12,
    "total_volume": 55000,
    "avg_tx_value": 4583.33
  },
  "transactions": [],
  "counterparty_metadata": []
}
```

## Python usage

```python
from src.client import FraudAPIClient

client = FraudAPIClient(
    base_url="http://localhost:8000",
    api_key="your-key",
)

result = client.analyze(
    {
        "wallet_address": "0xABCDEF1234567890ABCDEF1234567890ABCDEF12",
        "blockchain": "ethereum",
        "wallet_metadata": {
            "first_seen": "2024-01-01T00:00:00Z",
            "last_seen": "2024-06-01T00:00:00Z",
            "total_tx_count": 12,
            "total_volume": 55000,
            "avg_tx_value": 4583.33
        },
        "transactions": [],
        "counterparty_metadata": []
    }
)

print(result.risk_level)
print(result.risk_score)
```

## Synthetic training

You can generate phantom data and train the synthetic calibration layer:

```bash
python scripts/train_synthetic_detector.py --samples 240 --epochs 100000
```

This produces:

- CSV synthetic dataset
- Excel synthetic dataset
- JSON calibration model

These artifacts are written under `TRAINING_DIR` unless overridden.

Important limitation:

- synthetic training improves internal calibration only
- it does not prove real-world precision
- real-world accuracy still depends on real labeled fraud and non-fraud datasets

## Testing

Run the test suite:

```bash
pytest tests -q -p no:cacheprovider
```

## GitHub readiness notes

This repo is set up for GitHub use with:

- `.gitignore`
- MIT license
- GitHub Actions CI
- Docker support
- public installation and usage documentation

Generated runtime data such as `data/` contents should not be committed by default.
