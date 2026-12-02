"""Finite socket budgets for synchronous authorization and governance decisions."""
from botocore.config import Config


def decision_client_config() -> Config:
    """One SDK attempt: uncertain writes belong to readback recovery, not blind retry.

    These bound individual connect/read waits, not an entire paginated request or
    upstream credential resolution. Application decision claims remain necessary.
    """
    return Config(
        connect_timeout=2, read_timeout=5,
        retries={"mode": "standard", "total_max_attempts": 1},
    )
