import * as crypto from "crypto";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as s3 from "aws-cdk-lib/aws-s3";
import * as s3deploy from "aws-cdk-lib/aws-s3-deployment";
import { Construct } from "constructs";

/** Trusted build-time Python import closure, relative to api/src. */
export const TOOLING_BUNDLE_FILES: readonly string[] = [
  "agora/__init__.py", "agora/domains/__init__.py",
  "agora/domains/runtime/__init__.py", "agora/domains/runtime/deploy/__init__.py",
  "agora/domains/runtime/deploy/models.py", "agora/domains/runtime/deploy/tool_extract.py",
  "agora/domains/runtime/deploy/lambda_handler_template.py", "agora/shared/__init__.py",
  "agora/shared/message_codes.py", "agora/shared/mcp_sensitivity.py", "agora/shared/source_snapshot.py",
];
export const TOOLING_BUNDLE_PREFIX = "_tooling";
export const TOOLING_VERSION_FILE = "VERSION";
export interface AssembledBundle {
  readonly stagingDir: string;
  readonly version: string;
  readonly manifest: Readonly<Record<string, { sha256: string; size: number }>>;
}
function sha256(body: Buffer): string { return crypto.createHash("sha256").update(body).digest("hex"); }
function matches(dir: string, files: ReadonlyArray<{rel: string; body: Buffer}>): boolean {
  try {
    const actual: string[] = [];
    const walk = (folder: string): void => {
      for (const entry of fs.readdirSync(folder, {withFileTypes:true})) {
        const absolute = path.join(folder,entry.name);
        if (entry.isSymbolicLink()) throw new Error("tooling symlink");
        if (entry.isDirectory()) walk(absolute);
        else if (entry.isFile()) actual.push(path.relative(dir,absolute));
        else throw new Error("unexpected tooling entry");
      }
    };
    if (fs.lstatSync(dir).isSymbolicLink()) return false;
    walk(dir);
    if (actual.sort().join("\n") !== files.map(f=>f.rel).sort().join("\n")) return false;
    return files.every(({rel,body}) => {
      const target = path.join(dir,rel);
      return !fs.lstatSync(target).isSymbolicLink() && fs.readFileSync(target).equals(body);
    });
  } catch { return false; }
}

/** Content-addressed staging; cached bytes are checked, never trusted from VERSION alone. */
export function assembleToolingBundle(): AssembledBundle {
  const root = path.resolve(__dirname, "..", "..", "..", "api", "src");
  const files = [...TOOLING_BUNDLE_FILES].sort().map(rel => ({rel,body:fs.readFileSync(path.join(root,rel))}));
  const hash = crypto.createHash("sha256");
  for (const {rel,body} of files) hash.update(rel).update("\0").update(body).update("\0");
  const version = hash.digest("hex");
  files.push({rel:TOOLING_VERSION_FILE,body:Buffer.from(version+"\n")});
  const manifest = Object.fromEntries(files.map(({rel,body})=>[rel,{sha256:sha256(body),size:body.length}]));
  let stagingDir = path.join(os.tmpdir(), `agora-tooling-bundle-${version}`);
  if (!matches(stagingDir,files)) {
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "agora-tooling-scratch-"));
    try {
      for (const {rel,body} of files) {
        const dest = path.join(scratch,rel); fs.mkdirSync(path.dirname(dest),{recursive:true}); fs.writeFileSync(dest,body);
      }
      fs.renameSync(scratch,stagingDir);
    } catch (err) {
      if (matches(stagingDir,files)) {
        fs.rmSync(scratch,{recursive:true,force:true});
      } else if (fs.existsSync(stagingDir) && matches(scratch,files)) {
        // Keep the already complete private staging tree; never delete a cache
        // another synth may still be reading, nor reuse unexpected cached files.
        stagingDir = scratch;
      } else {
        fs.rmSync(scratch,{recursive:true,force:true});
        throw err;
      }
    }
  }
  return {stagingDir,version,manifest};
}

/** Inline trusted bootstrap: no code from S3 runs before all downloaded bytes match. */
export function toolingIntegrityCommand(bundle: AssembledBundle, directory = "/tmp/agora-tooling"): string {
  const script = [
    "import hashlib, json, pathlib, sys",
    `root = pathlib.Path(${JSON.stringify(directory)})`,
    `expected = json.loads(${JSON.stringify(JSON.stringify(bundle.manifest))})`,
    "if root.is_symlink() or not root.is_dir(): raise SystemExit('invalid tooling directory')",
    "actual = {}",
    "for item in root.rglob('*'):",
    "    if item.is_symlink(): raise SystemExit('tooling symlink rejected')",
    "    if item.is_file(): actual[item.relative_to(root).as_posix()] = item",
    "if set(actual) != set(expected): raise SystemExit('tooling file set mismatch')",
    "for name, spec in expected.items():",
    "    item = actual[name]",
    "    if item.stat().st_size != spec['size']: raise SystemExit('tooling size mismatch')",
    "    if hashlib.sha256(item.read_bytes()).hexdigest() != spec['sha256']: raise SystemExit('tooling digest mismatch')",
    "print('Trusted tooling content verified')",
  ].join("\n");
  return `python -I -S - <<'AGORA_TRUSTED_TOOLING_VERIFY'\n${script}\nAGORA_TRUSTED_TOOLING_VERIFY`;
}

export function addToolingBundle(scope: Construct, bucket: s3.Bucket): AssembledBundle {
  const bundle = assembleToolingBundle();
  new s3deploy.BucketDeployment(scope,"ToolingBundle",{
    sources:[s3deploy.Source.asset(bundle.stagingDir)], destinationBucket:bucket,
    destinationKeyPrefix:`${TOOLING_BUNDLE_PREFIX}/${bundle.version}`,
    // Existing jobs retain their exact prefix; the inline manifest rejects overwritten bytes.
    prune:false, retainOnDelete:true,
  });
  return bundle;
}
