"""Keep dependencies pointing one way.

Two graphs are checked against `scripts/layers.toml`:

* Backend crates: `[crates] layers` orders the `appv3/crates/*` crates,
  lowest first. A crate may depend only on crates in a lower layer, in every
  dependency section (normal, dev, build, target-specific): Cargo rejects a
  cycle between normal dependencies but not an upward edge, nor a cycle
  through dev-dependencies. A new crate goes in the lowest layer above
  everything it depends on.
* Web folders: a file under `web/src/<folder>/` may import only from folders
  at its own rank or below (`[web.ranks]`). The upward imports main already
  has are listed in `[web.allowed]` with the number of files that make them;
  the number may only go down.

It also checks that every crate root declares `#![forbid(unsafe_code)]` or
`#![deny(unsafe_code)]`, as `[unsafe]` says, so new unsafe code needs a
local `#[allow(unsafe_code)]` with its `// SAFETY:` reason.

Reads files only (no cargo, no node), so it runs in a second anywhere.
"""

from __future__ import annotations

import argparse
import re
import subprocess
import sys
import tomllib
from collections import defaultdict
from pathlib import Path

CONFIG = Path("scripts/layers.toml")
CRATE_PREFIX = "appv3-"
WEB_SRC = "web/src"
# `import … from '…'`, `export … from '…'`, `import('…')`, bare `import '…'`.
IMPORT_RE = re.compile(r"""(?:\bfrom\s+|\bimport\s*\(\s*|^\s*import\s+)['"]([^'"]+)['"]""", re.MULTILINE)
ROOT_FOLDER = "(root)"


def tracked(root: Path, *patterns: str) -> list[str]:
    result = subprocess.run(["git", "-C", str(root), "ls-files", "-z", "--", *patterns], check=False, capture_output=True)
    if result.returncode:
        raise RuntimeError("could not list tracked files with git")
    # A tracked file deleted in the working tree (a move not committed yet) is skipped, not read.
    return sorted(name for name in result.stdout.decode().split("\0") if name and (root / name).exists())


# ── crates ──────────────────────────────────────────────────────────────


DEP_SECTIONS = ("dependencies", "dev-dependencies", "build-dependencies")


def crate_deps(manifest: dict) -> list[tuple[str, str]]:
    """(workspace crate, section) for every dependency a manifest names."""
    sections = [(section, manifest.get(section, {})) for section in DEP_SECTIONS]
    for target, table in manifest.get("target", {}).items():
        sections += [(f"target.{target}.{section}", table.get(section, {})) for section in DEP_SECTIONS]
    return [(name.removeprefix(CRATE_PREFIX), section) for section, deps in sections for name in deps if name.startswith(CRATE_PREFIX)]


def check_crates(root: Path, layers: list[list[str]]) -> list[str]:
    layer_of = {crate: index for index, layer in enumerate(layers) for crate in layer}
    errors = []
    seen = set()
    for name in tracked(root, "appv3/crates/*/Cargo.toml"):
        crate = Path(name).parent.name
        seen.add(crate)
        if crate not in layer_of:
            errors.append(f"{name}: crate `{crate}` has no layer in {CONFIG} [crates]; put it in the lowest layer above everything it depends on")
            continue
        for dep, section in crate_deps(tomllib.loads((root / name).read_text(encoding="utf-8"))):
            if dep not in layer_of:
                errors.append(f"{name}: `{crate}` depends on unknown crate `{CRATE_PREFIX}{dep}` in [{section}]")
            elif layer_of[dep] >= layer_of[crate]:
                errors.append(
                    f"{name}: `{crate}` (layer {layer_of[crate]}) depends on `{dep}` (layer {layer_of[dep]}) in [{section}]; "
                    "a crate may depend only on lower layers. Move the shared piece down"
                )
    for crate in sorted(set(layer_of) - seen):
        errors.append(f"{CONFIG} [crates]: `{crate}` is not a crate any more; remove it")
    return errors


def check_unsafe(root: Path, rules: dict[str, str]) -> list[str]:
    errors = []
    for crate, level in sorted(rules.items()):
        roots = [p for p in tracked(root, f"appv3/crates/{crate}/src/lib.rs", f"appv3/crates/{crate}/src/main.rs", f"appv3/crates/{crate}/src/bin/*.rs")]
        if not roots:
            errors.append(f"{CONFIG} [unsafe]: `{crate}` has no crate root; remove its row")
        for name in roots:
            text = (root / name).read_text(encoding="utf-8")
            if not re.search(rf"^#!\[{level}\(unsafe_code\)\]", text, re.MULTILINE):
                errors.append(f"{name}: add `#![{level}(unsafe_code)]` at the top ({CONFIG} [unsafe])")
    for name in tracked(root, "appv3/crates/*/Cargo.toml"):
        crate = Path(name).parent.name
        if crate not in rules:
            errors.append(f"{CONFIG} [unsafe]: crate `{crate}` has no row; use \"forbid\" unless it needs unsafe code")
    return errors


# ── web ─────────────────────────────────────────────────────────────────


def is_web_source(name: str) -> bool:
    parts = Path(name).parts
    return "__tests__" not in parts and ".test." not in name and not name.endswith(".d.ts")


def folder_of(path: Path) -> str:
    """Top-level folder under web/src of a source path relative to web/src."""
    return path.parts[0] if len(path.parts) > 1 else ROOT_FOLDER


def import_target(source: Path, spec: str) -> Path | None:
    """`spec` imported from `source` (both relative to web/src), or None if external."""
    if spec.startswith("@/"):
        return Path(spec[2:])
    if spec.startswith("."):
        parts: list[str] = list(source.parent.parts)
        for piece in spec.split("/"):
            if piece == "..":
                if not parts:
                    return None
                parts.pop()
            elif piece not in (".", ""):
                parts.append(piece)
        return Path(*parts) if parts else None
    return None


def web_edges(root: Path) -> dict[tuple[str, str], list[str]]:
    """(from folder, to folder) -> files making that import."""
    edges: dict[tuple[str, str], set[str]] = defaultdict(set)
    for name in tracked(root, f"{WEB_SRC}/*.ts", f"{WEB_SRC}/*.tsx"):
        if not is_web_source(name):
            continue
        source = Path(name).relative_to(WEB_SRC)
        for spec in IMPORT_RE.findall((root / name).read_text(encoding="utf-8")):
            target = import_target(source, spec)
            if target is None or len(target.parts) < 2:
                continue
            edges[(folder_of(source), folder_of(target))].add(name)
    return {edge: sorted(files) for edge, files in edges.items()}


def check_web(root: Path, ranks: dict[str, int], allowed: dict[str, int]) -> list[str]:
    errors = []
    upward: dict[str, list[str]] = {}
    for (src, dst), files in sorted(web_edges(root).items()):
        if src == dst:
            continue
        for folder in (src, dst):
            if folder not in ranks:
                errors.append(f"{WEB_SRC}/{folder}: folder has no rank in {CONFIG} [web.ranks]; add one")
        if src in ranks and dst in ranks and ranks[src] < ranks[dst]:
            upward[f"{src} -> {dst}"] = files
    for edge, files in sorted(upward.items()):
        ceiling = allowed.get(edge, 0)
        if len(files) > ceiling:
            src, dst = edge.split(" -> ")
            errors.append(
                f"{edge}: {len(files)} files in {WEB_SRC}/{src} import from {WEB_SRC}/{dst}, a higher layer "
                f"({CONFIG} allows {ceiling}). Move the shared piece down, or pass it in from above:\n  "
                + "\n  ".join(files)
            )
        elif len(files) < ceiling:
            errors.append(f"{CONFIG} [web.allowed]: \"{edge}\" is down to {len(files)} files; lower it to {len(files)}")
    for edge, ceiling in sorted(allowed.items()):
        if edge not in upward and ceiling:
            errors.append(f"{CONFIG} [web.allowed]: \"{edge}\" has no files left; remove it")
    return errors


# ── main ────────────────────────────────────────────────────────────────


def check_repository(root: Path) -> list[str]:
    config = tomllib.loads((root / CONFIG).read_text(encoding="utf-8"))
    web = config.get("web", {})
    return (
        check_crates(root, config.get("crates", {}).get("layers", []))
        + check_unsafe(root, config.get("unsafe", {}))
        + check_web(root, web.get("ranks", {}), web.get("allowed", {}))
    )


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parents[1], help="repository root")
    args = parser.parse_args()
    try:
        errors = check_repository(args.root)
    except (OSError, RuntimeError, tomllib.TOMLDecodeError) as error:
        print(f"check_layers: {error}", file=sys.stderr)
        return 1
    if errors:
        print("\n".join(errors), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
