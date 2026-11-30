"""Keep folders narrow enough to scan.

A folder with more than 40 source files directly in it gets a warning, and
more than 60 fails: group the files into subfolders by what they are about.
Folders that were already wider are listed in `scripts/layers.toml`
`[folders]` with their count, which may only go down.

Tests, vendored and generated code are not counted.
"""

from __future__ import annotations

import argparse
import subprocess
import sys
import tomllib
from collections import Counter
from pathlib import Path

CONFIG = Path("scripts/layers.toml")
WARN = 40
LIMIT = 60
PATTERNS = ("*.rs", "*.ts", "*.tsx", "*.py", "*.swift", "*.kt")
SKIPPED_PARTS = frozenset({"__tests__", "tests", "vendor", "gen", "target", "node_modules", "fixtures"})


def tracked(root: Path) -> list[str]:
    result = subprocess.run(["git", "-C", str(root), "ls-files", "-z", "--", *PATTERNS], check=False, capture_output=True)
    if result.returncode:
        raise RuntimeError("could not list tracked files with git")
    return sorted(filter(None, result.stdout.decode().split("\0")))


def is_source(name: str) -> bool:
    path = Path(name)
    return not SKIPPED_PARTS.intersection(path.parts[:-1]) and ".test." not in path.name and not path.name.endswith(".d.ts")


def widths(names: list[str]) -> Counter[str]:
    return Counter(str(Path(name).parent) for name in names if is_source(name))


def check(counts: Counter[str], ceilings: dict[str, int]) -> tuple[list[str], list[str]]:
    """(errors, warnings)."""
    errors, warnings = [], []
    for folder, count in sorted(counts.items()):
        ceiling = ceilings.get(folder)
        if ceiling is not None:
            if count > ceiling:
                errors.append(f"{folder}: {count} source files, over its ceiling of {ceiling} in {CONFIG} [folders]. Move a group of them into a subfolder")
            elif count < ceiling:
                errors.append(f"{CONFIG} [folders]: \"{folder}\" is down to {count} files; lower it to {count}" + (" (or remove it)" if count <= LIMIT else ""))
        elif count > LIMIT:
            errors.append(f"{folder}: {count} source files directly in it, over {LIMIT}. Group them into subfolders by what they are about")
        elif count > WARN:
            warnings.append(f"{folder}: {count} source files directly in it (warns over {WARN}, fails over {LIMIT})")
    for folder in sorted(set(ceilings) - set(counts)):
        errors.append(f"{CONFIG} [folders]: \"{folder}\" has no source files; remove it")
    return errors, warnings


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parents[1], help="repository root")
    args = parser.parse_args()
    try:
        ceilings = tomllib.loads((args.root / CONFIG).read_text(encoding="utf-8")).get("folders", {})
        errors, warnings = check(widths(tracked(args.root)), ceilings)
    except (OSError, RuntimeError, tomllib.TOMLDecodeError) as error:
        print(f"check_folder_width: {error}", file=sys.stderr)
        return 1
    for warning in warnings:
        print(f"warning: {warning}", file=sys.stderr)
    if errors:
        print("\n".join(errors), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
