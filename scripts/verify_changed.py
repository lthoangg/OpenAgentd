#!/usr/bin/env python3
"""Run the ``make verify-*`` gates that cover the paths a change touches.

``make verify-quick`` always runs. Each changed path then adds the gates
listed for it in ``RULES``, so a change is checked by every surface that
compiles or reads it, not only by the one it lives in.

Inside a gate, the tests narrow to the change: ``verify-v3`` tests the
changed crates and every crate depending on them, and ``verify-web`` runs
the tests that import a changed file (Bun's ``--changed``) plus the tests
that read files from disk. A change that can reach everything (Cargo.lock,
a path dependency, the test preload, web config) runs the whole gate.

Usage:
    python3 scripts/verify_changed.py           # run the gates (``make verify-changed``)
    python3 scripts/verify_changed.py --list    # print them and run nothing
    python3 scripts/verify_changed.py --base origin/main

The change is everything since the merge base with the branch's upstream
(``origin/main`` when it has none), plus uncommitted and untracked files.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

# Path glob -> gates. `**` crosses directories, `*` stays inside one (the
# syntax of a workflow's `paths:`). scripts/tests/test_verify_changed.py
# fails when the workflow that runs a gate in CI is not triggered by a path
# listed for it here.
RULES: tuple[tuple[str, tuple[str, ...]], ...] = (
    ("appv3/**", ("verify-v3",)),
    ("web/**", ("verify-web",)),
    ("scripts/**", ("verify-scripts",)),
    ("desktop/src-tauri/**", ("verify-desktop",)),
    ("mobile/src-tauri/**", ("verify-mobile",)),
    # Cargo path dependencies: a crate change rebuilds everything linking it.
    ("native/cloud/**", ("verify-cloud", "verify-v3", "verify-mobile")),
    ("native/shell-core/**", ("verify-shell-core", "verify-desktop", "verify-mobile")),
    ("mobile/android-plugin/**", ("verify-mobile",)),
    # The preview script: the desktop shell compiles it in for public sites.
    ("appv3/crates/preview/assets/**", ("verify-desktop",)),
    # Sources the web tests read to hold the UI to the backend and the shells.
    ("appv3/crates/agent/data/**", ("verify-web",)),
    ("appv3/crates/preview/assets/**", ("verify-web",)),
    ("desktop/src-tauri/src/**", ("verify-web",)),
    ("mobile/src-tauri/src/**", ("verify-web",)),
    ("mobile/ios-widget/**", ("verify-web",)),
    ("mobile/android-plugin/**", ("verify-web",)),
    # First paint (lib/surface-parity.test.ts): every layer that paints before
    # the page is held to the page colour.
    ("mobile/scripts/patch-launch-screen.sh", ("verify-web",)),
    ("mobile/scripts/patch-android-theme.sh", ("verify-web",)),
    ("desktop/src-tauri/tauri.conf.json", ("verify-web",)),
    ("mobile/src-tauri/tauri.conf.json", ("verify-web",)),
    ("appv3/crates/preview/src/proxy.rs", ("verify-web",)),
    ("native/shell-core/src/preview_relay.rs", ("verify-web",)),
    # The Stage chapter: the token tests hold web/ to its values.
    ("design/redesign.md", ("verify-web",)),
    # Files the pytest contracts in scripts/tests guard.
    ("Makefile", ("verify-scripts",)),
    ("install.sh", ("verify-scripts",)),
    ("install.ps1", ("verify-scripts",)),
    (".github/workflows/**", ("verify-scripts",)),
    (".agents/skills/oad/debug/scripts/**", ("verify-scripts",)),
    (".agents/skills/oad/drive/scripts/**", ("verify-scripts",)),
    ("appv3/contract/**", ("verify-scripts",)),
    ("desktop/scripts/**", ("verify-scripts",)),
    ("desktop/src-tauri/**", ("verify-scripts",)),
    ("mobile/**", ("verify-scripts",)),
    ("web/package.json", ("verify-scripts",)),
    ("web/bun.lock", ("verify-scripts",)),
    # The macOS signing test, out of verify-scripts because it takes ~20 s.
    ("desktop/scripts/sign-macos-release.sh", ("verify-signing",)),
    ("desktop/src-tauri/entitlements.plist", ("verify-signing",)),
    (".github/workflows/release-desktop.yml", ("verify-signing",)),
    ("scripts/tests/test_sign_macos_release.py", ("verify-signing",)),
)

# Run order: cheapest first.
ORDER = (
    "verify-scripts",
    "verify-signing",
    "verify-web",
    "verify-shell-core",
    "verify-cloud",
    "verify-v3",
    "verify-desktop",
    "verify-mobile",
)


def glob_matches(glob: str, path: str) -> bool:
    parts: list[str] = []
    i = 0
    while i < len(glob):
        if glob.startswith("**/", i):
            parts.append("(?:.*/)?")
            i += 3
        elif glob.startswith("**", i):
            parts.append(".*")
            i += 2
        elif glob[i] == "*":
            parts.append("[^/]*")
            i += 1
        else:
            parts.append(re.escape(glob[i]))
            i += 1
    return re.fullmatch("".join(parts), path) is not None


def targets_for(paths: list[str]) -> list[str]:
    """The gates for these repository-relative paths, in run order."""
    wanted = {target for glob, targets in RULES for target in targets if any(glob_matches(glob, path) for path in paths)}
    return [target for target in ORDER if target in wanted]


CRATE = re.compile(r"appv3/crates/([^/]+)/")


def v3_packages(paths: list[str], crates: dict[str, tuple[str, set[str]]]) -> list[str] | None:
    """The appv3 packages a change can break: those whose folder it touches,
    plus every workspace package that depends on one of them, directly or
    not. ``crates`` maps a folder under appv3/crates to (package, its
    workspace dependencies). None means the whole workspace: a path outside
    any crate (Cargo.toml, Cargo.lock, contract/) or outside appv3 (a path
    dependency such as native/cloud) can reach every package."""
    touched: set[str] = set()
    for path in paths:
        if "verify-v3" not in targets_for([path]):
            continue
        match = CRATE.match(path)
        if not match or match.group(1) not in crates:
            return None
        touched.add(crates[match.group(1)][0])
    wanted = set(touched)
    while True:
        more = {name for name, deps in crates.values() if name not in wanted and deps & wanted}
        if not more:
            return sorted(wanted)
        wanted |= more


WEB_IMPORT = re.compile(r"""from\s+["'](@/[^"']+|\.{1,2}/[^"']+)["']""")
SETUP = "web/src/__tests__/setup.ts"
# Tests that read files from disk instead of importing them: Bun's
# --changed cannot see what they depend on, so they always run.
DISK_READ = re.compile(r"readFileSync|readdirSync|readFile\(|Bun\.file\(")


def preload_closure(root: Path) -> set[str]:
    """The test preload and every web/src module it imports, directly or not.
    Bun's --changed does not follow the preload, so a change here runs all."""
    seen: set[str] = set()
    todo = [SETUP]
    while todo:
        path = todo.pop()
        if path in seen:
            continue
        seen.add(path)
        for spec in WEB_IMPORT.findall((root / path).read_text(encoding="utf-8")):
            # os.path.normpath folds "../", so the path stays relative to root.
            base = "web/src/" + spec[2:] if spec.startswith("@/") else os.path.normpath(Path(path).parent / spec)
            for candidate in (base, *(base + ext for ext in (".ts", ".tsx", "/index.ts", "/index.tsx"))):
                if (root / candidate).is_file():
                    todo.append(candidate)
                    break
    return seen


def web_tests_changed_only(paths: list[str], root: Path) -> bool:
    """Whether Bun's --changed can pick the web tests: every changed web
    path is source under web/src that the preload does not import."""
    web = [p for p in paths if p.startswith("web/")]
    if any(not p.startswith("web/src/") for p in web):
        return False
    return not set(web) & preload_closure(root)


def disk_reading_tests(root: Path) -> list[str]:
    tests = root / "web" / "src" / "__tests__"
    return sorted(
        str(f.relative_to(root / "web"))
        for f in tests.rglob("*.test.ts*")
        if DISK_READ.search(f.read_text(encoding="utf-8"))
    )


def workspace_crates(root: Path) -> dict[str, tuple[str, set[str]]]:
    """appv3's packages from ``cargo metadata``, in the shape v3_packages reads."""
    out = subprocess.run(
        ["cargo", "metadata", "--manifest-path", str(root / "appv3" / "Cargo.toml"), "--format-version", "1", "--no-deps", "--locked"],
        capture_output=True,
        text=True,
        check=True,
    )
    meta = json.loads(out.stdout)
    members = set(meta["workspace_members"])
    packages = [p for p in meta["packages"] if p["id"] in members]
    names = {p["name"] for p in packages}
    return {Path(p["manifest_path"]).parent.name: (p["name"], {d["name"] for d in p["dependencies"]} & names) for p in packages}


def _git(root: Path, *args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(["git", "-C", str(root), *args], capture_output=True, text=True, check=False)


def default_base(root: Path) -> str:
    upstream = _git(root, "rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}")
    return upstream.stdout.strip() if upstream.returncode == 0 else "origin/main"


def merge_base(root: Path, base: str) -> str:
    out = _git(root, "merge-base", "HEAD", base)
    if out.returncode:
        raise RuntimeError(f"no merge base with {base}: {out.stderr.strip()}")
    return out.stdout.strip()


def changed_files(root: Path, base: str) -> list[str]:
    """Paths that differ from the merge base with ``base``, in the tree as it is now."""
    tracked = _git(root, "diff", "--name-only", "-z", merge_base(root, base))
    untracked = _git(root, "ls-files", "--others", "--exclude-standard", "-z")
    if tracked.returncode or untracked.returncode:
        raise RuntimeError(f"git could not list the change: {tracked.stderr}{untracked.stderr}".strip())
    return sorted(set(filter(None, (tracked.stdout + untracked.stdout).split("\0"))))


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--base", help="ref to compare with (default: the upstream branch, else origin/main)")
    parser.add_argument("--list", action="store_true", help="print the gates and run nothing")
    args = parser.parse_args()

    base = args.base or default_base(ROOT)
    try:
        paths = changed_files(ROOT, base)
    except RuntimeError as error:
        print(f"verify_changed: {error}", file=sys.stderr)
        return 2
    if not paths:
        print(f"verify_changed: nothing changed against {base}")
        return 0
    targets = ["verify-quick", *targets_for(paths)]
    if "verify-v3" in targets:
        packages = v3_packages(paths, workspace_crates(ROOT))
        if packages is not None:
            targets.append("V3_PACKAGES=" + " ".join(f"-p {name}" for name in packages))
    if "verify-web" in targets and web_tests_changed_only(paths, ROOT):
        targets.append(f"WEB_TESTS=--changed={merge_base(ROOT, base)} src/__tests__")
        targets.append("WEB_DISK_TESTS=" + " ".join(disk_reading_tests(ROOT)))
    print(f"verify_changed: {len(paths)} changed path(s) against {base}: make {' '.join(targets)}", flush=True)
    if args.list:
        return 0
    return subprocess.run(["make", "-C", str(ROOT), *targets], check=False).returncode


if __name__ == "__main__":
    raise SystemExit(main())
