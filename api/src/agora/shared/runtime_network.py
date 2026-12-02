"""Listener addresses shared by generated agents and managed deployment.

These are network configuration values, not authorization controls. A managed
listener still requires the Runtime's JWT authorizer and allowed clients.
"""
from typing import Final

LOCAL_RUNTIME_HOST: Final = "127.0.0.1"
MANAGED_RUNTIME_HOST: Final = "0.0.0.0"
