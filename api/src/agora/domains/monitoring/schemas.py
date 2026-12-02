from pydantic import BaseModel, model_validator
from typing import Literal

class Reconciliation(BaseModel):
    expected: list[str] | None
    observed: list[str] | None
    verdict: Literal["coherent", "diverged", "unknown"]
    reason: Literal[
        "unknown_authorization",
        "not_applicable",
        "builtin_reachability_unprobed",
        "verify_missing",
        "report_invalid",
        "invalid_tool_identifier",
        "verify_unknown",
        "self_validation",
        "deployment_version_mismatch",
        "verdict_conflict",
        "declaration_unresolvable",
    ] | None = None
    expected_source: Literal["deployment_ledger", "runtime_selfcheck"]
    observed_source: Literal["deployment_ledger", "runtime_selfcheck"]
    self_validation: bool = False

    @model_validator(mode="after")
    def mark_self_validation(self) -> "Reconciliation":
        self.self_validation = self.expected_source == self.observed_source
        return self
