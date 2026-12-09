"""Build and verify a release manifest without network access."""
import argparse
import hashlib
import json
import os
import re
from datetime import datetime, timezone
from pathlib import Path

PUBLIC_FILES = ("index.html", "style.css", "app.js", "odds-freshness.js", "data/odds.json")
MANIFEST = "data/build.json"


def reject_constant(value):
    raise ValueError(f"Invalid JSON constant: {value}")


def read_json(raw):
    return json.loads(raw, parse_constant=reject_constant)


def fingerprint(path):
    if not path.is_file() or path.is_symlink():
        raise ValueError(f"Missing or unsafe file: {path.name}")
    raw = path.read_bytes()
    return {"sha256": hashlib.sha256(raw).hexdigest(), "bytes": len(raw)}


def describe(root):
    files = {name: fingerprint(root / name) for name in PUBLIC_FILES}
    data = read_json((root / "data/odds.json").read_bytes())
    if not isinstance(data, dict) or not isinstance(data.get("events"), list):
        raise ValueError("Invalid publication schema")
    return files, len(data["events"])


def create_manifest(root, commit, run_id, run_attempt):
    if not re.fullmatch(r"[a-f0-9]{40}", commit):
        raise ValueError("Invalid commit identifier")
    if not run_id.isdecimal() or not run_attempt.isdecimal():
        raise ValueError("Invalid workflow identifier")
    files, count = describe(root)
    manifest = {
        "schema_version": 1,
        "commit": commit,
        "run_id": run_id,
        "run_attempt": run_attempt,
        "built_at": datetime.now(timezone.utc).isoformat(),
        "files": files,
        "data_sha256": files["data/odds.json"]["sha256"],
        "data_bytes": files["data/odds.json"]["bytes"],
        "event_count": count,
    }
    path = root / MANIFEST
    path.write_text(json.dumps(manifest, indent=2, allow_nan=False) + "\n", encoding="utf-8")
    return manifest


def verify_manifest(root):
    path = root / MANIFEST
    if not path.is_file() or path.is_symlink():
        raise ValueError("Missing or unsafe manifest")
    manifest = read_json(path.read_bytes())
    if not isinstance(manifest, dict) or manifest.get("schema_version") != 1:
        raise ValueError("Unsupported manifest")
    if not isinstance(manifest.get("commit"), str) or not re.fullmatch(r"[a-f0-9]{40}", manifest["commit"]):
        raise ValueError("Invalid release commit")
    for field in ("run_id", "run_attempt"):
        if not isinstance(manifest.get(field), str) or not manifest[field].isdecimal():
            raise ValueError("Invalid workflow identifier")
    files, count = describe(root)
    if manifest.get("files") != files:
        raise ValueError("Public file integrity mismatch")
    if (manifest.get("event_count") != count
            or manifest.get("data_sha256") != files["data/odds.json"]["sha256"]
            or manifest.get("data_bytes") != files["data/odds.json"]["bytes"]):
        raise ValueError("Publication metadata mismatch")
    return manifest


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("command", choices=["create", "verify"])
    parser.add_argument("--root", type=Path, default=Path("site"))
    args = parser.parse_args()
    if args.command == "create":
        create_manifest(args.root, os.environ["GITHUB_SHA"], os.environ["GITHUB_RUN_ID"],
                        os.environ["GITHUB_RUN_ATTEMPT"])
    verified = verify_manifest(args.root)
    print(f"Release verified: {verified['commit']} / {len(verified['files'])} public files")


if __name__ == "__main__":
    main()
