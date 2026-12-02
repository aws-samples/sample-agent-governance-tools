#!/usr/bin/env python3
"""Reject a deployment assembly with unresolved CDK lookups or placeholder AZs."""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("assembly", type=Path)
    parser.add_argument("--account", required=True)
    parser.add_argument("--region", required=True)
    args = parser.parse_args(argv)
    manifest = json.loads((args.assembly / "manifest.json").read_text())
    errors = []
    if manifest.get("missing"):
        errors.append("Unresolved CDK context: " + ", ".join(x["key"] for x in manifest["missing"]))
    count = 0
    for name, artifact in manifest["artifacts"].items():
        if artifact.get("type") != "aws:cloudformation:stack":
            continue
        count += 1
        expected = f"aws://{args.account}/{args.region}"
        if artifact.get("environment") != expected:
            errors.append(f"{name}: environment must be {expected}")
        template = json.loads((args.assembly / artifact["properties"]["templateFile"]).read_text())
        for logical_id, resource in template.get("Resources", {}).items():
            if resource["Type"] == "AWS::EC2::Subnet":
                az = resource.get("Properties", {}).get("AvailabilityZone")
                if not isinstance(az, str) or not az.startswith(args.region) or "dummy" in az:
                    errors.append(f"{name}/{logical_id}: unresolved AvailabilityZone {az!r}")
    if not count:
        errors.append("No CloudFormation stack templates found")
    if errors:
        print("\n".join(errors), file=sys.stderr)
        return 1
    print(f"Deployment assembly validated: {count} stacks, exact account/region, resolved availability zones")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
