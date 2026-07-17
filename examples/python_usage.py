"""
Example Python SDK usage for Fraud API.
"""

from src.client import FraudAPIClient


client = FraudAPIClient(
    base_url="http://localhost:8000",
    api_key="replace-me",
)

sample_request = {
    "wallet_address": "0xABCDEF1234567890ABCDEF1234567890ABCDEF12",
    "blockchain": "ethereum",
    "wallet_metadata": {
        "first_seen": "2023-01-15T00:00:00Z",
        "last_seen": "2024-06-01T10:05:00Z",
        "total_tx_count": 42,
        "total_volume": 87.5,
        "avg_tx_value": 2.08,
    },
}

analysis = client.analyze(sample_request, idempotency_key="example-001")
screening = client.screen(sample_request)
plans = client.pricing_plans()
features = client.feature_catalog()

print(analysis.risk_level)
print(screening.screening_decision)
print([plan.plan_id for plan in plans])
print(features.capabilities)
