"""Public defaults stay in one region without silently overriding explicit config."""
import os
import unittest
from unittest.mock import patch

from agora.shared.config import load_config


class PublicRegionTests(unittest.TestCase):
    def config(self, **extra):
        values = {
            "AGORA_ROLE": "local", "AGORA_STAGE": "dev", "AGORA_AUTH_MODE": "test",
            "AGORA_TABLE_NAME": "fixture", "AGORA_BUCKET_NAME": "fixture",
            **extra,
        }
        with patch.dict(os.environ, values, clear=True):
            return load_config()

    def test_all_public_service_defaults_use_us_east_1(self):
        cfg = self.config()
        for field in ("region", "source_region", "deploy_region", "identity_region"):
            with self.subTest(field=field):
                self.assertEqual(getattr(cfg, field), "us-east-1")

    def test_explicit_existing_environment_is_not_silently_retargeted(self):
        cfg = self.config(AGORA_SOURCE_REGION="eu-west-1", AGORA_DEPLOY_REGION="eu-west-1")
        self.assertEqual(cfg.source_region, "eu-west-1")
        self.assertEqual(cfg.deploy_region, "eu-west-1")
        self.assertEqual(cfg.region, "us-east-1")

    def test_generated_agent_uses_public_region(self):
        from agora.domains.playground.scaffold import MODEL_ID_MAP, ScaffoldSpec, build_scaffold
        files = build_scaffold(ScaffoldSpec(
            name="region-check", model=next(iter(MODEL_ID_MAP)),
            description="region fixture", system_prompt="region fixture",
        ))
        self.assertIn(b"AWS_REGION=us-east-1\n", files[".env.example"])


if __name__ == "__main__":
    unittest.main()
