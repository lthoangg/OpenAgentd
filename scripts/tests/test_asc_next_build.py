"""mobile/scripts/asc-next-build.py numbers a local TestFlight upload.

CI's Public Beta runs number their builds by run number (68, 69, 70…). A
local Internal build takes the next sub-number of the highest build (69.1,
69.2…), which sorts after every build so far and before CI's next run.
"""

from __future__ import annotations

import importlib.util
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[2] / "mobile" / "scripts" / "asc-next-build.py"
spec = importlib.util.spec_from_file_location("asc_next_build", SCRIPT)
asc = importlib.util.module_from_spec(spec)
spec.loader.exec_module(asc)


@pytest.mark.parametrize(
    ("builds", "expected"),
    [
        (["68", "69", "67"], "69.1"),
        (["69", "69.1"], "69.2"),
        (["69.1", "69.9", "69.10"], "69.11"),
        # CI ran again after a local build: start under its number.
        (["69", "69.2", "70"], "70.1"),
        (["9", "10"], "10.1"),
        ([], "1.1"),
    ],
)
def test_next_local_build_sorts_after_every_build(builds: list[str], expected: str) -> None:
    assert asc.next_local_build(builds) == expected


@pytest.mark.parametrize("state", ["READY_FOR_SALE", "READY_FOR_DISTRIBUTION", "PENDING_DEVELOPER_RELEASE", "REPLACED_WITH_NEW_VERSION"])
def test_a_version_apple_approved_has_a_closed_train(state: str) -> None:
    assert asc.train_closed([state])


@pytest.mark.parametrize("states", [[], ["PREPARE_FOR_SUBMISSION"], ["WAITING_FOR_REVIEW"], ["REJECTED"]])
def test_a_version_not_yet_approved_takes_uploads(states: list[str]) -> None:
    assert not asc.train_closed(states)


class FakeAsc:
    def __init__(self, builds: list[str], store: list[tuple[str, str]]):
        self.builds = builds
        self.store = store
        self.calls: list[str] = []

    def __call__(self, method: str, path: str, body=None):
        assert method == "GET", "it only reads"
        self.calls.append(path)
        if path.startswith("/v1/apps?"):
            return 200, {"data": [{"id": "app1"}]}
        if path.startswith("/v1/builds?"):
            return 200, {"data": [{"attributes": {"version": v}} for v in self.builds]}
        if path.startswith("/v1/apps/app1/appStoreVersions?"):
            return 200, {"data": [{"attributes": {"versionString": v, "appStoreState": s}} for v, s in self.store]}
        raise AssertionError(path)


def test_plan_numbers_the_upload_from_every_build_of_the_app() -> None:
    fake = FakeAsc(["69", "68", "3"], [("3.67.0", "READY_FOR_SALE")])
    assert asc.plan(fake, "3.68.0") == "69.1"


def test_plan_refuses_a_version_already_on_the_app_store() -> None:
    fake = FakeAsc(["69"], [("3.67.0", "READY_FOR_SALE")])
    with pytest.raises(SystemExit, match="3.67.0 is on the App Store"):
        asc.plan(fake, "3.67.0")
