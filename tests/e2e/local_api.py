"""Synthetic local E2E adapters. Never imported by application code or deployed.

Run only on loopback; AWS service adapters are replaced in this process.
"""
from contextlib import ExitStack
from dataclasses import replace
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import Mock, patch
import uuid

from fastapi import FastAPI
from agora.domains.catalog import router as catalog
from agora.domains.catalog.aux_store import AuxStore
from agora.domains.catalog.registry.models import RecordNotFound, RecordStatus, RegistryRecord
from agora.domains.catalog.responsibility import CatalogAssetResponsibility
from agora.domains.governance import router as governance
from agora.domains.governance.registration_gate import GovernanceRegistrationGate
from agora.domains.governance.store import GovStore
from agora.domains.governance.trust_adapter import GovernanceTrustAdapter
from agora.domains.identity.middleware import IdentityMiddleware
from agora.domains.identity.service import IdentityService
from agora.domains.identity.store import InMemoryIdentityStore
from agora.domains.monitoring.router import router as monitoring
from agora.shared import deps


class Registry:
    def __init__(self, aux):
        self.records = {}
        self.aux = aux

    def create_record(self, registry_id, name, descriptor_type, descriptors, record_version, **kwargs):
        record_id = str(uuid.uuid4())
        rec = RegistryRecord(record_id, registry_id, name, descriptor_type, record_version,
                             RecordStatus.DRAFT, descriptors=descriptors, **kwargs,
                             updated_at=datetime.now(timezone.utc).isoformat())
        self.records[record_id] = rec
        self.aux.set_meta(record_id, owner_contact=rec.owner_contact)
        return rec

    def get_record(self, registry_id, record_id):
        if record_id not in self.records:
            raise RecordNotFound(record_id)
        return self.records[record_id]

    def submit_for_approval(self, registry_id, record_id):
        assert self.records[record_id].status == RecordStatus.DRAFT
        self.records[record_id] = replace(self.records[record_id], status=RecordStatus.PENDING_APPROVAL)
        return RecordStatus.PENDING_APPROVAL

    def update_status(self, registry_id, record_id, status, reason=""):
        assert self.records[record_id].status != RecordStatus.DRAFT
        self.records[record_id] = replace(self.records[record_id], status=status)
        return status

    def list_records(self, registry_id, **kwargs):
        return list(self.records.values())

    def search(self, registry_id, **kwargs):
        return [r for r in self.records.values() if r.status == RecordStatus.APPROVED]

    def find_by_source_asset_id(self, registry_id, asset_id):
        return []

    def list_agent_monitoring_records(self, registry_id):
        # Exercise the real route without manufacturing aggregate measurements.
        return SimpleNamespace(records=[], observed_population=0, truncated=False)


class LocalEnvironment:
    def __init__(self):
        self.patches = ExitStack()
        self.aux = AuxStore()
        self.registry = Registry(self.aux)
        self.store = GovStore()
        self.identity = InMemoryIdentityStore()
        self.deploy = Mock()
        self.deploy.batch_agent_monitoring_jobs.return_value = {}
        self.deploy.gateway_target_quota.return_value = {}
        self.requests = Mock()
        settings = SimpleNamespace(auth_mode="test", stage="test")
        self.app = FastAPI()
        self.app.include_router(catalog.router)
        self.app.include_router(governance.router)
        self.app.include_router(monitoring)
        self.app.add_middleware(IdentityMiddleware, service=IdentityService(settings))

    def start(self):
        values = {"_backends_ready": True, "_adapter": self.registry, "_registry_id": "local-e2e",
                  "_aux": self.aux, "_gov_store": self.store, "_identity_store": self.identity,
                  "_deploy_service": self.deploy, "_request_log": self.requests,
                  "_registration_gate": GovernanceRegistrationGate(self.registry, "local-e2e", self.store),
                  "_trust_summary_port": GovernanceTrustAdapter(self.store, self.registry, "local-e2e")}
        for name, value in values.items():
            self.patches.enter_context(patch.object(deps, name, value, create=True))
        responsibility = CatalogAssetResponsibility(self.registry, "local-e2e", self.aux)
        self.patches.enter_context(patch.object(deps, "get_asset_responsibility_port", lambda: responsibility))
        self.patches.enter_context(patch.object(catalog, "get_asset_responsibility_port", lambda: responsibility))
        # Abort any accidental SDK client construction; no AWS credentials are needed.
        self.patches.enter_context(patch("boto3.client", side_effect=AssertionError("AWS access forbidden in local E2E")))
        self.patches.enter_context(patch("boto3.resource", side_effect=AssertionError("AWS access forbidden in local E2E")))
        return self

    def close(self):
        self.patches.close()


if __name__ == "__main__":
    import uvicorn
    environment = LocalEnvironment().start()
    try:
        uvicorn.run(environment.app, host="127.0.0.1", port=18787)
    finally:
        environment.close()
