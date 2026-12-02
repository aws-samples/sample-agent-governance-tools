import json
import subprocess
import unittest

from agora.domains.catalog.install.models import OS, Shell
from agora.domains.catalog.install.recipes import ConfigEntryRecipe


class InstallCommandSecurityTests(unittest.TestCase):
    def test_shell_metacharacters_remain_one_literal_argument(self):
        for endpoint in [
            "https://example.com/mcp;printf${IFS}UNEXPECTED",
            "https://example.com/mcp?x=$(printf${IFS}UNEXPECTED)",
            "https://example.com/mcp?a=1&b=2",
            "https://example.com/mcp?a='quoted'",
        ]:
            with self.subTest(endpoint=endpoint):
                instruction = ConfigEntryRecipe().build("test", endpoint, OS.MACOS)
                result = subprocess.run(
                    ["/bin/bash", "--noprofile", "--norc", "-c",
                     'claude(){ printf "%s\\n" "$@"; }\n' + instruction.command],
                    capture_output=True, text=True, check=True, timeout=5,
                    env={"PATH": "/usr/bin:/bin"},
                )
                self.assertEqual(result.stdout.splitlines(),
                                 ["mcp", "add", "--transport", "http", "test", endpoint])

    def test_powershell_quotes_endpoint_and_reports_its_shell(self):
        value = "https://example.com/mcp?q='$env:PATH;$(exit)'"
        result = ConfigEntryRecipe().build("test", value, OS.WINDOWS)
        self.assertEqual(result.shell, Shell.POWERSHELL.value)
        self.assertTrue(result.command.endswith("'" + value.replace("'", "''") + "'"))
        self.assertEqual(json.loads(json.dumps(result.config_snippet))["mcpServers"]["test"]["url"], value)

    def test_invalid_endpoint_cannot_become_a_cli_option(self):
        for value in ["--danger", "file:///etc/passwd", "https://x\ncommand",
                      "https://user:password@example.com/mcp"]:
            with self.subTest(value=value), self.assertRaises(ValueError):
                ConfigEntryRecipe().build("test", value, OS.MACOS)
