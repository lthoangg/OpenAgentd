from __future__ import annotations

import importlib.util
from collections import Counter
from pathlib import Path


def _load():
    path = Path(__file__).resolve().parents[2] / "scripts" / "check_folder_width.py"
    spec = importlib.util.spec_from_file_location("check_folder_width", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


mod = _load()


def _files(folder: str, count: int, ext: str = "ts") -> list[str]:
    return [f"{folder}/f{i}.{ext}" for i in range(count)]


def test_a_narrow_folder_passes_quietly():
    assert mod.check(mod.widths(_files("web/src/a", 40)), {}) == ([], [])


def test_a_folder_over_40_warns_and_over_60_fails():
    assert mod.check(mod.widths(_files("web/src/a", 41)), {}) == (
        [], ["web/src/a: 41 source files directly in it (warns over 40, fails over 60)"]
    )
    errors, _ = mod.check(mod.widths(_files("web/src/a", 61)), {})
    assert errors == ["web/src/a: 61 source files directly in it, over 60. Group them into subfolders by what they are about"]


def test_tests_vendored_and_type_files_are_not_counted():
    names = _files("web/src/__tests__/a", 70) + _files("appv3/vendor/x", 70, "rs") + [f"web/src/b/t{i}.d.ts" for i in range(70)]
    assert mod.widths(names) == Counter()


def test_a_recorded_wide_folder_may_not_grow_and_must_shrink_its_ceiling():
    assert mod.check(Counter({"web/src/lib": 107}), {"web/src/lib": 107}) == ([], [])
    assert mod.check(Counter({"web/src/lib": 108}), {"web/src/lib": 107})[0] == [
        "web/src/lib: 108 source files, over its ceiling of 107 in scripts/layers.toml [folders]. Move a group of them into a subfolder"
    ]
    assert mod.check(Counter({"web/src/lib": 100}), {"web/src/lib": 107})[0] == [
        'scripts/layers.toml [folders]: "web/src/lib" is down to 100 files; lower it to 100'
    ]
