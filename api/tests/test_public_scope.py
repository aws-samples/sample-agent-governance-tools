"""Offline regression for the supported public feature boundary."""
import ast
import io
import runpy
import tempfile
import os
import sys
import unittest
import zipfile
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import ModuleType
from unittest.mock import Mock, patch

from agora.domains.monitoring.retention import (
    RawTelemetryPolicyWindow,
    raw_telemetry_policy_window,
)
from agora.domains.playground.scaffold import (
    MODEL_ID_MAP, ScaffoldSpec, build_scaffold, scaffold_to_zip,
)
from agora.shared.runtime_network import LOCAL_RUNTIME_HOST, MANAGED_RUNTIME_HOST


class PublicScopeTests(unittest.TestCase):
    def test_generated_server_defaults_to_loopback_and_accepts_managed_runtime_binding(self):
        files = build_scaffold(ScaffoldSpec(
            name="bind-regression", model=next(iter(MODEL_ID_MAP)),
            description="Synthetic regression", system_prompt="Reply concisely.",
        ))
        handler = ModuleType("agent.handler")
        handler.handle_jsonrpc = Mock()
        handler.load_agent_card = Mock()
        tools = ModuleType("agent.tools")
        tools.set_call_handle = Mock()
        tools.set_user_token = Mock()
        for configured, expected in [
            (None, LOCAL_RUNTIME_HOST), (MANAGED_RUNTIME_HOST, MANAGED_RUNTIME_HOST),
        ]:
            with self.subTest(configured=configured), patch.dict(os.environ, {}, clear=True), \
                 patch.dict(sys.modules, {"agent.handler": handler, "agent.tools": tools}), \
                 patch("uvicorn.run") as run:
                if configured is not None:
                    os.environ["AGORA_BIND_HOST"] = configured
                with tempfile.TemporaryDirectory() as directory:
                    main = Path(directory) / "main.py"
                    main.write_bytes(files["main.py"])
                    imported = runpy.run_path(str(main))
                    run.assert_not_called()
                    self.assertTrue(callable(imported["serve"]))
                    runpy.run_path(str(main), run_name="__main__")
                self.assertEqual(run.call_args.kwargs, {"host": expected, "port": 9000})

    def test_initializr_generates_executable_python_and_downloadable_zip(self):
        spec = ScaffoldSpec(
            name="scope-regression", model=next(iter(MODEL_ID_MAP)),
            description="Synthetic regression", system_prompt="Reply concisely.",
        )
        files = build_scaffold(spec)
        python_files = [name for name in files if name.endswith(".py")]
        self.assertTrue(python_files)
        for name in python_files:
            ast.parse(files[name], filename=name)
        with zipfile.ZipFile(io.BytesIO(scaffold_to_zip(files))) as archive:
            self.assertEqual(set(archive.namelist()), set(files))
            for name, content in files.items():
                self.assertEqual(archive.read(name), content)

    def test_retention_boundary_does_not_offer_archive_restore(self):
        start = datetime(2026, 1, 1, tzinfo=timezone.utc)
        self.assertEqual(
            raw_telemetry_policy_window(start, as_of=start + timedelta(days=29)),
            RawTelemetryPolicyWindow.CLOUDWATCH,
        )
        self.assertEqual(
            raw_telemetry_policy_window(start, as_of=start + timedelta(days=30)),
            RawTelemetryPolicyWindow.EXPIRED,
        )

    def test_role_owned_poller_survives_without_http_switch(self):
        from agora.server import _poller_enabled
        with patch.dict(os.environ, {"AGORA_ROLE": "portal", "AGORA_POLLER_ENABLED": "1"}):
            self.assertTrue(_poller_enabled())
        with patch.dict(os.environ, {"AGORA_ROLE": "portal", "AGORA_POLLER_ENABLED": "0"}):
            with self.assertRaises(RuntimeError):
                _poller_enabled()

    def test_remaining_api_routes_and_removed_feature_routes(self):
        from agora.server import app
        paths = set(app.openapi()["paths"])
        for path in (
            "/api/health", "/api/playground/scaffold",
            "/api/admin/monitoring/retention-policy",
        ):
            self.assertIn(path, paths)
        self.assertFalse(any(
            path.startswith(("/api/bundles", "/api/publish/connection", "/api/dev/poller"))
            for path in paths
        ))
