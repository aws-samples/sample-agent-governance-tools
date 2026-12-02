"""Offline regression tests for the deployment assembly gate."""
import io
import json
import runpy
import sys
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

CHECK = Path(__file__).with_name("check-assembly.py")


class AssemblyGateTests(unittest.TestCase):
    def check(self, az="us-east-1a", missing=None, environment=None, stacks=True):
        with tempfile.TemporaryDirectory() as directory:
            assembly = Path(directory)
            manifest = {
                "artifacts": {
                    "Scan": {
                        "type": "aws:cloudformation:stack",
                        "environment": environment or "aws://123456789012/us-east-1",
                        "properties": {"templateFile": "Scan.template.json"},
                    }
                } if stacks else {},
            }
            if missing:
                manifest["missing"] = [{"key": missing}]
            (assembly / "manifest.json").write_text(json.dumps(manifest))
            (assembly / "Scan.template.json").write_text(json.dumps({
                "Resources": {
                    "Subnet": {
                        "Type": "AWS::EC2::Subnet",
                        "Properties": {"AvailabilityZone": az},
                    }
                }
            }))
            output, errors = io.StringIO(), io.StringIO()
            argv = [str(CHECK), str(assembly), "--account", "123456789012", "--region", "us-east-1"]
            with (
                patch.object(sys, "argv", argv),
                redirect_stdout(output),
                redirect_stderr(errors),
                self.assertRaises(SystemExit) as result,
            ):
                # Exercise the real file, __main__ guard, parser, output and
                # exit status without spawning another operating-system process.
                runpy.run_path(str(CHECK), run_name="__main__")
            return SimpleNamespace(returncode=result.exception.code,
                                   stdout=output.getvalue(), stderr=errors.getvalue())

    def test_import_does_not_parse_arguments_or_validate_files(self):
        output = io.StringIO()
        with patch.object(sys, "argv", [str(CHECK), "--invalid"]), redirect_stdout(output):
            namespace = runpy.run_path(str(CHECK))
        self.assertTrue(callable(namespace["main"]))
        self.assertEqual(output.getvalue(), "")

    def test_resolved_assembly_passes(self):
        self.assertEqual(self.check().returncode, 0)

    def test_missing_context_blocks_even_with_plausible_zone(self):
        result = self.check(missing="availability-zones:account=123456789012:region=us-east-1")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Unresolved CDK context", result.stderr)

    def test_placeholder_or_unresolved_zone_blocks(self):
        for az in ["dummy1a", "dummy1b", "us-east-1dummy", "us-west-2a", None,
                   {"Fn::Select": [0, {"Fn::GetAZs": ""}]}]:
            with self.subTest(az=az):
                result = self.check(az=az)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("unresolved AvailabilityZone", result.stderr)

    def test_wrong_account_or_region_blocks(self):
        for environment in ["aws://999999999999/us-east-1", "aws://123456789012/us-west-2"]:
            with self.subTest(environment=environment):
                result = self.check(environment=environment)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("environment must be", result.stderr)

    def test_empty_assembly_blocks(self):
        result = self.check(stacks=False)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("No CloudFormation stack templates found", result.stderr)


if __name__ == "__main__":
    unittest.main()
