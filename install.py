#!/usr/bin/env python3
"""Install or update the VSCode Gradient Themes (`iamqazolp.vscode-gradient-themes`) extension."""

from __future__ import annotations

import argparse
import json
import shutil
import subprocess
from pathlib import Path

EXT_ID = "iamqazolp.vscode-gradient-themes"
COPY_ITEMS = (
    "extension.js",
    "uninstall.js",
    "lib",
    "package.json",
    "themes",
    "css",
    "js",
    "media",
    "theme_preview.html",
    "README.md",
    "CHANGELOG.md",
    "LICENSE",
)

WORKBENCH_CANDIDATES = (
    Path("/Applications/Visual Studio Code.app/Contents/Resources/app/out/vs/code/electron-browser/workbench/workbench.html"),
    Path("/Applications/Visual Studio Code.app/Contents/Resources/app/out/vs/code/electron-browser/workbench/workbench.esm.html"),
    Path("/Applications/Visual Studio Code.app/Contents/Resources/app/out/vs/code/electron-sandbox/workbench/workbench.html"),
    Path("/Applications/Visual Studio Code.app/Contents/Resources/app/out/vs/code/electron-sandbox/workbench/workbench.esm.html"),
    Path("/Applications/Cursor.app/Contents/Resources/app/out/vs/code/electron-browser/workbench/workbench.html"),
    Path("/Applications/Windsurf.app/Contents/Resources/app/out/vs/code/electron-browser/workbench/workbench.html"),
)


def patch_local_workbench_html(extension_path: Path) -> None:
    """Inject the overlay with the same code the extension uses, so it finds nothing to redo."""
    html_paths = [str(p) for p in WORKBENCH_CANDIDATES if p.exists()]
    if html_paths:
        subprocess.run(
            ["node", str(extension_path / "lib" / "overlay.js"), "patch", str(extension_path), *html_paths],
            check=True,
        )


def set_package_version(repo_root: Path, new_version: str) -> str:
    pkg_path = repo_root / "package.json"
    pkg = json.loads(pkg_path.read_text(encoding="utf-8"))
    cleaned = new_version.strip().lstrip("v")
    pkg["version"] = cleaned
    pkg_path.write_text(json.dumps(pkg, indent=2) + "\n", encoding="utf-8")
    return cleaned


def install_extension(repo_root: Path) -> list[Path]:
    pkg = json.loads((repo_root / "package.json").read_text(encoding="utf-8"))
    ext_version = str(pkg["version"])
    ext_dir_name = f"{EXT_ID}-{ext_version}"

    home = Path.home()
    ext_roots = [
        home / ".vscode" / "extensions",
        home / ".antigravity" / "extensions",
        home / ".cursor" / "extensions",
    ]

    installed_paths: list[Path] = []
    for idx, root in enumerate(ext_roots):
        if idx > 0 and not root.exists():
            continue
        root.mkdir(parents=True, exist_ok=True)
        target = root / ext_dir_name

        # Remove older version directories of the same extension
        for old_dir in root.glob(f"{EXT_ID}-*"):
            if old_dir.resolve() != target.resolve() and old_dir.resolve() != repo_root.resolve():
                if old_dir.is_symlink():
                    old_dir.unlink()
                elif old_dir.is_dir():
                    shutil.rmtree(old_dir, ignore_errors=True)

        if repo_root.resolve() != target.resolve():
            if target.is_symlink():
                target.unlink()
            elif target.is_dir():
                shutil.rmtree(target)
            target.mkdir(parents=True, exist_ok=True)
            for item_name in COPY_ITEMS:
                src = repo_root / item_name
                if not src.exists():
                    continue
                dst = target / item_name
                if src.is_dir():
                    shutil.copytree(
                        src,
                        dst,
                        ignore=shutil.ignore_patterns("__pycache__", "*.pyc", ".DS_Store"),
                    )
                else:
                    shutil.copy2(src, dst)

        ext_json = root / "extensions.json"
        if ext_json.exists():
            try:
                ext_list = json.loads(ext_json.read_text(encoding="utf-8"))
                ext_list = [
                    e
                    for e in ext_list
                    if str(e.get("identifier", {}).get("id", "")).lower() != EXT_ID.lower()
                ]
                ext_list.append(
                    {
                        "identifier": {"id": EXT_ID},
                        "version": ext_version,
                        "location": {"$mid": 1, "path": str(target), "scheme": "file"},
                        "relativeLocation": ext_dir_name,
                    }
                )
                ext_json.write_text(json.dumps(ext_list, indent=2), encoding="utf-8")
            except Exception as exc:
                print(f"[WARN] Could not update {ext_json}: {exc}")

        installed_paths.append(target)

    return installed_paths


def package_vsix(repo_root: Path) -> None:
    pkg = json.loads((repo_root / "package.json").read_text(encoding="utf-8"))
    ext_name = str(pkg["name"])
    ext_version = str(pkg["version"])
    expected_vsix = f"{ext_name}-{ext_version}.vsix"

    for old_vsix in repo_root.glob(f"{ext_name}-*.vsix"):
        if old_vsix.name != expected_vsix:
            old_vsix.unlink()
            print(f"[OK] Removed old VSIX: {old_vsix.name}")

    subprocess.run(["npm", "run", "package"], cwd=repo_root, check=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Install, bump version, or package VSCode Gradient Themes.")
    parser.add_argument(
        "-v",
        "--version",
        help="Bump version in package.json (single source of truth) before installing/packaging.",
    )
    parser.add_argument(
        "-p",
        "--package",
        action="store_true",
        help="Remove old .vsix files and build the new .vsix package.",
    )
    args = parser.parse_args()

    root = Path(__file__).resolve().parent
    if args.version:
        updated_ver = set_package_version(root, args.version)
        print(f"[OK] Bumped version in package.json to: {updated_ver}")

    paths = install_extension(root)
    for p in paths:
        print(f"[OK] Installed to: {p}")
    patch_local_workbench_html(paths[0])

    if args.package:
        package_vsix(root)
