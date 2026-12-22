"""mobile/scripts/asc-app-store.py submits a processed build for App Store review."""

from __future__ import annotations

import importlib.util
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[2] / "mobile" / "scripts" / "asc-app-store.py"
spec = importlib.util.spec_from_file_location("asc_app_store", SCRIPT)
assert spec and spec.loader
asc = importlib.util.module_from_spec(spec)
spec.loader.exec_module(asc)


def version(vid: str, string: str, state: str, release: str = "MANUAL") -> dict:
    return {"id": vid, "attributes": {"versionString": string, "appVersionState": state, "releaseType": release}}


class FakeAsc:
    def __init__(self, versions: list[dict], submissions: list[dict] | None = None, items: list[dict] | None = None):
        self.versions = versions
        self.submissions = submissions or []
        self.items = items or []
        self.calls: list[tuple[str, str, object]] = []

    def __call__(self, method: str, path: str, body):
        self.calls.append((method, path, body))
        if method == "GET":
            if path.startswith("/v1/apps?"):
                return 200, {"data": [{"id": "app1"}]}
            if path.startswith("/v1/apps/app1/appStoreVersions?"):
                return 200, {"data": self.versions}
            if path.startswith("/v1/builds?"):
                assert "filter%5Bversion%5D=58" in path and "3.66.0" in path
                return 200, {"data": [{"id": "b58", "attributes": {"processingState": "VALID"}}]}
            if path.endswith("/appStoreVersionLocalizations"):
                return 200, {"data": [{"id": "loc1", "attributes": {"locale": "en-US"}}]}
            if path.startswith("/v1/reviewSubmissions?"):
                return 200, {"data": self.submissions}
            if "/items" in path:
                return 200, {"data": self.items}
            if path.startswith("/v1/appStoreVersions/"):
                return 200, {"data": version("v1", "3.66.0", "WAITING_FOR_REVIEW")}
        if method == "POST" and path == "/v1/appStoreVersions":
            return 201, {"data": {"id": "vnew"}}
        if method == "POST" and path == "/v1/reviewSubmissions":
            return 201, {"data": {"id": "subnew"}}
        if method in ("POST", "PATCH"):
            return 200, {"data": {}}
        raise AssertionError((method, path))

    def writes(self) -> list[tuple[str, str]]:
        return [(m, p) for m, p, _ in self.calls if m != "GET"]

    def body(self, method: str, path: str):
        return next(b for m, p, b in self.calls if (m, p) == (method, path))


def run(fake: FakeAsc, **kwargs) -> str:
    return asc.submit(fake, "3.66.0", "58", kwargs.pop("whats_new", "Fixes"), sleep=lambda _: None, **kwargs)


def test_renames_the_open_version_attaches_the_build_and_submits():
    fake = FakeAsc([version("v1", "3.65.0", "PREPARE_FOR_SUBMISSION"), version("v0", "3.64.0", "READY_FOR_SALE")],
                   submissions=[{"id": "sub1", "attributes": {"state": "READY_FOR_REVIEW"}}])
    outcome = run(fake)
    assert fake.writes() == [
        ("PATCH", "/v1/appStoreVersions/v1"),
        ("PATCH", "/v1/appStoreVersions/v1/relationships/build"),
        ("PATCH", "/v1/appStoreVersionLocalizations/loc1"),
        ("POST", "/v1/reviewSubmissionItems"),
        ("PATCH", "/v1/reviewSubmissions/sub1"),
    ]
    assert fake.body("PATCH", "/v1/appStoreVersions/v1")["data"]["attributes"] == {
        "versionString": "3.66.0", "releaseType": "AFTER_APPROVAL"}
    assert fake.body("PATCH", "/v1/appStoreVersions/v1/relationships/build") == {"data": {"type": "builds", "id": "b58"}}
    assert fake.body("PATCH", "/v1/reviewSubmissions/sub1")["data"]["attributes"] == {"submitted": True}
    assert "WAITING_FOR_REVIEW" in outcome


def test_creates_the_version_and_submission_when_none_is_open():
    fake = FakeAsc([version("v0", "3.65.0", "READY_FOR_SALE")])
    run(fake, whats_new=None)
    assert fake.writes() == [
        ("POST", "/v1/appStoreVersions"),
        ("PATCH", "/v1/appStoreVersions/vnew/relationships/build"),
        ("POST", "/v1/reviewSubmissions"),
        ("POST", "/v1/reviewSubmissionItems"),
        ("PATCH", "/v1/reviewSubmissions/subnew"),
    ]


def test_does_not_add_a_version_the_submission_already_has():
    fake = FakeAsc([version("v1", "3.66.0", "DEVELOPER_REJECTED", "AFTER_APPROVAL")],
                   submissions=[{"id": "sub1", "attributes": {"state": "UNRESOLVED_ISSUES"}}],
                   items=[{"relationships": {"appStoreVersion": {"data": {"id": "v1"}}}}])
    run(fake, whats_new=None)
    assert ("POST", "/v1/reviewSubmissionItems") not in fake.writes()
    assert ("PATCH", "/v1/appStoreVersions/v1") not in fake.writes()
    assert fake.writes()[-1] == ("PATCH", "/v1/reviewSubmissions/sub1")


def test_stops_when_the_version_is_already_submitted():
    fake = FakeAsc([version("v1", "3.66.0", "WAITING_FOR_REVIEW")])
    assert "nothing to do" in run(fake)
    assert fake.writes() == []


def test_refuses_while_another_submission_is_in_review():
    fake = FakeAsc([version("v1", "3.65.0", "PREPARE_FOR_SUBMISSION")],
                   submissions=[{"id": "sub9", "attributes": {"state": "IN_REVIEW"}}])
    with pytest.raises(SystemExit, match="already IN_REVIEW"):
        run(fake)
    assert ("PATCH", "/v1/reviewSubmissions/sub9") not in fake.writes()


class InReview(FakeAsc):
    """3.65.0 waits for review; Apple hands it back one look after it is withdrawn."""

    def __init__(self):
        super().__init__([version("v1", "3.65.0", "WAITING_FOR_REVIEW")],
                         submissions=[{"id": "sub9", "attributes": {"state": "WAITING_FOR_REVIEW"}}])
        self.looks = 0

    def __call__(self, method, path, body):
        if (method, path) == ("PATCH", "/v1/reviewSubmissions/sub9"):
            assert body["data"]["attributes"] == {"canceled": True}
            assert any(p.startswith("/v1/builds?") for _, p, _ in self.calls), "withdrawn before the new build was there"
            self.submissions = []
        elif not self.submissions and path.startswith("/v1/apps/app1/appStoreVersions?"):
            self.looks += 1
            if self.looks == 2:
                self.versions = [version("v1", "3.65.0", "DEVELOPER_REJECTED")]
        return super().__call__(method, path, body)


def test_withdraws_the_version_in_review_and_submits_the_new_one_in_its_place():
    fake = InReview()
    run(fake, whats_new=None, withdraw=True)
    assert fake.writes() == [
        ("PATCH", "/v1/reviewSubmissions/sub9"),
        ("PATCH", "/v1/appStoreVersions/v1"),
        ("PATCH", "/v1/appStoreVersions/v1/relationships/build"),
        ("POST", "/v1/reviewSubmissions"),
        ("POST", "/v1/reviewSubmissionItems"),
        ("PATCH", "/v1/reviewSubmissions/subnew"),
    ]


def test_a_dry_run_only_says_it_would_withdraw(capsys):
    fake = InReview()
    assert "dry run" in run(fake, withdraw=True, dry_run=True)
    assert fake.writes() == []
    assert "would withdraw review submission sub9" in capsys.readouterr().out


def test_dry_run_changes_nothing(capsys):
    fake = FakeAsc([version("v1", "3.65.0", "PREPARE_FOR_SUBMISSION")],
                   submissions=[{"id": "sub1", "attributes": {"state": "READY_FOR_REVIEW"}}])
    outcome = run(fake, dry_run=True)
    assert fake.writes() == []
    assert "dry run" in outcome
    assert "would submit for App Store review" in capsys.readouterr().out


def test_a_refused_submission_shows_apples_errors():
    class Refusing(FakeAsc):
        def __call__(self, method, path, body):
            if method == "PATCH" and path.startswith("/v1/reviewSubmissions/"):
                self.calls.append((method, path, body))
                return 409, {"errors": [{"meta": {"associatedErrors": {"v1": ["APP_DATA_USAGES_REQUIRED"]}}}]}
            return super().__call__(method, path, body)

    fake = Refusing([version("v1", "3.66.0", "PREPARE_FOR_SUBMISSION", "AFTER_APPROVAL")],
                    submissions=[{"id": "sub1", "attributes": {"state": "READY_FOR_REVIEW"}}],
                    items=[{"relationships": {"appStoreVersion": {"data": {"id": "v1"}}}}])
    with pytest.raises(SystemExit, match="APP_DATA_USAGES_REQUIRED"):
        run(fake)
