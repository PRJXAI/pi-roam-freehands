#!/usr/bin/env python3
"""Regenerate crate notices offline from a fetched, locked Cargo graph."""

import json
from pathlib import Path
import subprocess

root = Path(__file__).resolve().parents[1]
packages = json.loads(subprocess.check_output(
    ["cargo", "metadata", "--frozen", "--format-version", "1"], cwd=root))["packages"]
lines = ["Cargo.lock dependencies of freehands-speech (including build and target-specific crates).",
         "Where offered as an alternative, the MIT license is used. See also THIRD-PARTY-NOTICES.md.", ""]
texts = {}
for crate in sorted(packages, key=lambda p: p["name"]):
    if crate["name"] in ("freehands-speech", "speech-engine"):
        continue  # our crate and the separately attributed pi-roam-voice engine
    folder = Path(crate["manifest_path"]).parent
    name = f'{crate["name"]} {crate["version"]}'
    lines.append(f'{name}: {crate["license"]} ({crate["repository"]})')
    files = sorted(folder.glob("LICENSE-MIT*")) or sorted(folder.glob("LICENSE*"))
    if not files:
        raise ValueError(f"missing license for {name}")
    files.extend(f for f in folder.iterdir() if f.name in ("COPYRIGHT", "LICENSE-UNICODE", "NOTICE") and f not in files)
    for file in sorted(files):
        text = file.read_text(encoding="utf8").strip()
        texts.setdefault(text, []).append(name)
for text, names in texts.items():
    lines.extend(["", "=" * 80, ", ".join(names), "=" * 80, "", text])
(root / "licenses/rust-crates.txt").write_text("\n".join(lines) + "\n", encoding="utf8")
