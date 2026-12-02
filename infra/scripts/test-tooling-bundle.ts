import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { assembleToolingBundle } from "../lib/runtime-deploy/tooling-bundle";

// Exercise the actual CodeBuild import chain without repository packages.
const { stagingDir } = assembleToolingBundle();
const script = [
  "import sys",
  "sys.path.insert(0, sys.argv[1])",
  "import agora.domains.runtime.deploy.tool_extract",
  "from agora.domains.runtime.deploy.models import name_conflict_message",
  "assert name_conflict_message('runtime_exists', 'example')['code'] == 'deploy.runtime_name_taken'",
  "print('Tooling import and localized error codes verified')",
].join("\n");
const output = execFileSync(
  process.env.AGORA_TEST_PYTHON || "python3",
  ["-I", "-S", "-B", "-c", script, stagingDir],
  { encoding: "utf8" },
);
assert.match(output, /verified/);
console.log(output.trim());
