from __future__ import annotations

import importlib.util
import subprocess
from pathlib import Path


def _load(name: str):
    path = Path(__file__).resolve().parents[2] / "scripts" / f"{name}.py"
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


mod = _load("check_layers")

CONFIG = """
[crates]
layers = [["core"], ["tools"]]

[unsafe]
core = "forbid"
tools = "deny"

[web.ranks]
api = 0
stores = 1
components = 2

[web.allowed]
{allowed}
"""


def _repo(tmp_path: Path, files: dict[str, str], allowed: str = "") -> Path:
    base = {
        "scripts/layers.toml": CONFIG.format(allowed=allowed),
        "appv3/crates/core/Cargo.toml": '[package]\nname = "appv3-core"\n',
        "appv3/crates/core/src/lib.rs": "#![forbid(unsafe_code)]\n",
        "appv3/crates/tools/Cargo.toml": '[package]\nname = "appv3-tools"\n[dependencies]\nappv3-core.workspace = true\n',
        "appv3/crates/tools/src/lib.rs": "//! Tools.\n#![deny(unsafe_code)]\n",
    }
    for name, text in {**base, **files}.items():
        path = tmp_path / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)
    subprocess.run(["git", "init", "-q", str(tmp_path)], check=True)
    subprocess.run(["git", "-C", str(tmp_path), "add", "-A"], check=True)
    return tmp_path


def test_the_recorded_layering_passes(tmp_path):
    assert mod.check_repository(_repo(tmp_path, {})) == []


def test_a_tracked_file_deleted_in_the_working_tree_is_skipped(tmp_path):
    root = _repo(tmp_path, {"web/src/api/client.ts": "export const x = 1\n"})
    (root / "web/src/api/client.ts").unlink()
    assert mod.check_repository(root) == []


def test_a_crate_depending_on_a_higher_crate_is_named(tmp_path):
    root = _repo(tmp_path, {"appv3/crates/core/Cargo.toml": '[package]\nname = "appv3-core"\n[dependencies]\nappv3-tools.workspace = true\n'})
    [error] = mod.check_repository(root)
    assert error == (
        "appv3/crates/core/Cargo.toml: `core` (layer 0) depends on `tools` (layer 1) in [dependencies]; "
        "a crate may depend only on lower layers. Move the shared piece down"
    )


def test_external_crates_are_free(tmp_path):
    manifest = '[package]\nname = "appv3-core"\n[dependencies]\nserde = "1"\n[features]\nappv3-fake = []\n'
    assert mod.check_repository(_repo(tmp_path, {"appv3/crates/core/Cargo.toml": manifest})) == []


def test_every_dependency_section_counts(tmp_path):
    """Dev, build and target-specific dependencies may not point up either:
    Cargo allows a cycle through dev-dependencies."""
    manifest = (
        '[package]\nname = "appv3-core"\n'
        "[dev-dependencies]\nappv3-tools.workspace = true\n"
        "[target.'cfg(unix)'.dependencies]\nappv3-tools = { path = \"../tools\" }\n"
        "[build-dependencies.appv3-tools]\nworkspace = true\n"
    )
    errors = mod.check_repository(_repo(tmp_path, {"appv3/crates/core/Cargo.toml": manifest}))
    assert [e.split(" in [")[1].split("]")[0] for e in errors] == ["dev-dependencies", "build-dependencies", "target.cfg(unix).dependencies"]


def test_a_new_crate_needs_a_layer(tmp_path):
    root = _repo(tmp_path, {"appv3/crates/extra/Cargo.toml": '[package]\nname = "appv3-extra"\n'})
    errors = mod.check_repository(root)
    assert errors[0] == (
        "appv3/crates/extra/Cargo.toml: crate `extra` has no layer in scripts/layers.toml [crates]; "
        "put it in the lowest layer above everything it depends on"
    )


def test_a_crate_root_without_its_unsafe_attribute_is_named(tmp_path):
    root = _repo(tmp_path, {"appv3/crates/core/src/lib.rs": "pub fn f() {}\n"})
    assert mod.check_repository(root) == [
        "appv3/crates/core/src/lib.rs: add `#![forbid(unsafe_code)]` at the top (scripts/layers.toml [unsafe])"
    ]


def test_an_upward_web_import_fails_and_lists_the_file(tmp_path):
    root = _repo(tmp_path, {
        "web/src/stores/a.ts": "import { Button } from '@/components/ui/button'\n",
        "web/src/components/ui/button.tsx": "export const Button = 1\n",
    })
    [error] = mod.check_repository(root)
    assert error.startswith("stores -> components: 1 files in web/src/stores import from web/src/components, a higher layer (scripts/layers.toml allows 0)")
    assert error.endswith("web/src/stores/a.ts")


def test_relative_and_dynamic_imports_are_resolved(tmp_path):
    root = _repo(tmp_path, {
        "web/src/api/a.ts": "const m = await import('../stores/b')\nexport * from \"../components/c\"\n",
        "web/src/stores/b.ts": "export {}\n",
        "web/src/components/c.ts": "export {}\n",
    })
    errors = mod.check_repository(root)
    assert [e.split(":")[0] for e in errors] == ["api -> components", "api -> stores"]


def test_downward_imports_tests_and_packages_pass(tmp_path):
    root = _repo(tmp_path, {
        "web/src/components/a.tsx": "import x from '@/stores/s'\nimport React from 'react'\n",
        "web/src/stores/s.ts": "import { y } from '@/api/y'\n",
        "web/src/api/y.ts": "export const y = 1\n",
        "web/src/__tests__/api/y.test.ts": "import a from '@/components/a'\n",
    })
    assert mod.check_repository(root) == []


def test_an_allowed_upward_import_may_only_shrink(tmp_path):
    files = {"web/src/stores/a.ts": "import '@/components/x'\n", "web/src/components/x.ts": ""}
    assert mod.check_repository(_repo(tmp_path / "same", files, '"stores -> components" = 1')) == []
    assert mod.check_repository(_repo(tmp_path / "fewer", files, '"stores -> components" = 2')) == [
        'scripts/layers.toml [web.allowed]: "stores -> components" is down to 1 files; lower it to 1'
    ]


def test_a_new_web_folder_needs_a_rank(tmp_path):
    root = _repo(tmp_path, {"web/src/widgets/a.ts": "import '@/api/y'\n", "web/src/api/y.ts": ""})
    assert mod.check_repository(root) == ["web/src/widgets: folder has no rank in scripts/layers.toml [web.ranks]; add one"]
