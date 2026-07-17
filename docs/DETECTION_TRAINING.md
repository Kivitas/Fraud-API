# Detection and Calibration

The detector in this API is deterministic. It is not a learned model, and it should not be described as one. Precision improves here through three layers:

1. Better evidence in the request payload
2. Better feature extraction and chain-aware signal scoring
3. Offline evaluation against labeled samples, followed by threshold calibration

## Current detector architecture

`src/analyzer.py` now evaluates wallets through:

- feature extraction
- pattern detection
- signal scoring
- category scoring
- compliance/alert generation

Important output fields:

- `feature_vector`
- `signal_summary`
- `detected_patterns`
- `risk_categories`
- `data_quality`

`signal_summary` is intended to explain the highest-signal detector evidence in a form that downstream systems can consume without reverse-engineering raw patterns.

## What changed

The detector now uses additional precision-oriented features:

- `temporal_concentration_ratio`
- `max_counterparty_exposure_ratio`
- `round_trip_counterparty_ratio`
- `high_risk_volume_ratio`
- `burst_transaction_ratio`
- `average_path_complexity`

It also uses chain-specific thresholds from `src/rules.py` instead of burying every threshold in analyzer logic.

## False-positive controls

The detector now avoids several common mistakes:

- service counterparties are discounted only when they were actually interacted with
- sanctions and mixer flags only trigger from interacted counterparties
- data-quality scoring only uses relevant counterparty intelligence, not all labels passed in the request
- pass-through detection requires actual flow symmetry and dispersion, not just one inbound followed by one outbound

## Calibration workflow

Use `src/training.py` to evaluate the detector on labeled examples.

Example:

```python
import asyncio

from src.models import LabeledWalletSample
from src.training import FraudDetectorTrainer


async def main():
    trainer = FraudDetectorTrainer()
    samples = [
        LabeledWalletSample(
            request={
                "wallet_address": "0x123",
                "blockchain": "ethereum",
                "wallet_metadata": {
                    "first_seen": "2024-01-01T00:00:00Z",
                    "last_seen": "2024-01-03T00:00:00Z",
                    "total_tx_count": 4,
                    "total_volume": 1000,
                    "avg_tx_value": 250,
                },
                "transactions": [],
            },
            expected_risk_level="low",
            expected_min_score=0,
            expected_max_score=25,
        )
    ]

    report = await trainer.evaluate(samples)
    print(report.model_dump())


asyncio.run(main())
```

The evaluation report includes:

- exact level accuracy
- within-band accuracy
- mean absolute score error
- high-risk precision
- high-risk recall
- recommended thresholds for the selected analysis profile

## Synthetic phantom-data training

The repo now includes a repeatable synthetic training path in `src/training.py` and `scripts/train_synthetic_detector.py`.

It does three things:

1. generates labeled phantom wallet requests across low, medium, high, and critical risk bands
2. exports dataset artifacts to CSV and Excel
3. trains a lightweight calibration layer that adjusts the deterministic score

Example:

```bash
python scripts/train_synthetic_detector.py --samples 240 --epochs 100000
```

Artifacts are written to:

- `SYNTHETIC_DATASET_CSV_PATH`
- `SYNTHETIC_DATASET_XLSX_PATH`
- `SYNTHETIC_MODEL_PATH`

The API will reload the synthetic calibration model automatically when the model file changes.

## What “training” means here

In this repo, “training” should mean calibration and validation unless you introduce a separate statistical model pipeline. If a real model is added later, keep it separate from the deterministic engine and require:

- a versioned dataset contract
- reproducible feature generation
- held-out evaluation
- threshold governance
- rollback-safe model versioning

## Next step for real precision gains

If you want a meaningful jump beyond heuristics, the next inputs are not more code tricks. They are:

- labeled fraud and non-fraud wallet datasets
- entity intelligence feeds
- sanctions and service labeling refresh jobs
- chain-specific benchmark cohorts
- threshold tuning based on measured false-positive and false-negative rates
