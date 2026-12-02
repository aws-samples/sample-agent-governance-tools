import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { spawnSync } from "node:child_process";

const root = resolve(import.meta.dirname, "..");
const output = mkdtempSync(join(tmpdir(), "agora-foundation-test-"));
const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(
  ([key]) => !/^(AWS_|AGORA_|CDK_)/.test(key),
));
function synth(context, destination) {
  return spawnSync(join(root, "node_modules/.bin/ts-node"),
    ["--prefer-ts-exts", "bin/agora.ts"], {
      cwd: root, encoding: "utf8",
      env: {
        ...cleanEnv, CDK_DEFAULT_ACCOUNT: "123456789012", CDK_DEFAULT_REGION: "us-east-1",
        CDK_OUTDIR: destination, CDK_CONTEXT_JSON: JSON.stringify(context),
        AWS_EC2_METADATA_DISABLED: "true",
      },
    });
}
try {
  const result = synth({ stage: "dev", foundationOnly: "true" }, output);
  assert.equal(result.status, 0, result.stderr);
  const templates = readdirSync(output).filter(name => name.endsWith(".template.json")).sort();
  assert.deepEqual(templates, ["AgoraCatalogStorage-dev.template.json", "AgoraIdentity-dev.template.json"]);
  const identity = JSON.parse(readFileSync(join(output, templates[1]), "utf8"));
  assert.ok(identity.Resources.HumanUserPool74F3E044);
  assert.ok(identity.Outputs.HumanCognitoClientId);
  assert.ok(identity.Outputs.IdentityDataTableName);
  for (const [context, error] of [
    [{ stage: "dev", foundationOnly: "invalid" }, "foundationOnly must be"],
    [{ stage: "dev", foundationOnly: "true", portal: "true" }, "cannot be combined"],
  ]) {
    const invalid = synth(context, join(output, "invalid"));
    assert.notEqual(invalid.status, 0);
    assert.ok(invalid.stderr.includes(error));
  }
  console.log("Foundation phase synthesizes only storage and Identity without pre-existing Cognito inputs (offline)");
} finally {
  rmSync(output, { recursive: true, force: true });
}
