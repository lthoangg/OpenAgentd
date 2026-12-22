#!/usr/bin/env python3
"""Submit a processed iOS build for App Store review.

Run by ``submit-app-store.yml`` once ``release-ios.yml``
has uploaded the build and testers have tried it. It:

1. stops early if the version is already waiting for, in, or past review;
   with ``--withdraw``, takes another version out of review once the new build
   is there;
2. renames the open App Store version (or creates one) to ``--version`` with
   release type ``AFTER_APPROVAL``;
3. attaches the build picked by version and build number, never "latest";
4. sets "What's New" on every localization when ``--whats-new`` is given;
5. adds the version to the open review submission (or creates one when there
   is none) and submits it.

``--dry-run`` reads everything and prints each change instead of making it.

Usage:
  asc-app-store.py --key-file AuthKey_<id>.p8 --version 3.66.0 --build 123 [--whats-new TEXT] [--withdraw] [--dry-run]

Environment: ASC_API_KEY (key id) and ASC_API_ISSUER (issuer id).
Needs ``pyjwt[crypto]`` for the ES256 token.
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import os
import sys
import time
from pathlib import Path
from typing import Any, Callable

_spec = importlib.util.spec_from_file_location("asc_public_beta", Path(__file__).with_name("asc-public-beta.py"))
assert _spec and _spec.loader
beta = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(beta)

Request = Callable[[str, str, Any], tuple[int, Any]]
query = beta.query

# A version Apple still lets us edit and submit.
EDITABLE = {"PREPARE_FOR_SUBMISSION", "DEVELOPER_REJECTED", "REJECTED", "METADATA_REJECTED", "INVALID_BINARY"}
# A version that is already submitted or further along.
SUBMITTED = {"WAITING_FOR_REVIEW", "IN_REVIEW", "PENDING_DEVELOPER_RELEASE", "PENDING_APPLE_RELEASE",
             "PROCESSING_FOR_APP_STORE", "READY_FOR_SALE", "READY_FOR_DISTRIBUTION", "ACCEPTED"}
IN_REVIEW = "WAITING_FOR_REVIEW,IN_REVIEW"
OPEN_SUBMISSION = f"READY_FOR_REVIEW,UNRESOLVED_ISSUES,{IN_REVIEW}"


def fail(message: str) -> SystemExit:
    return SystemExit(f"asc-app-store: error: {message}")


def ok(status: int, body: Any, what: str) -> Any:
    if status not in (200, 201, 204):
        raise fail(f"{what} failed (HTTP {status}): {json.dumps(body)}")
    return body


def state_of(version: dict) -> str:
    attrs = version.get("attributes") or {}
    return attrs.get("appVersionState") or attrs.get("appStoreState") or ""


class Writer:
    """Sends a change, or prints it under ``--dry-run``."""

    def __init__(self, request: Request, dry_run: bool):
        self.request, self.dry_run = request, dry_run

    def __call__(self, method: str, path: str, body: Any, what: str) -> Any:
        if self.dry_run:
            print(f"asc-app-store: would {what}: {method} {path} {json.dumps(body)}", flush=True)
            return {"data": {"id": "dry-run"}}
        result = ok(*self.request(method, path, body), what)
        print(f"asc-app-store: {what}", flush=True)
        return result


def submit(request: Request, version: str, build: str, whats_new: str | None, dry_run: bool = False,
           withdraw: bool = False, timeout: float = 45 * 60, sleep: Callable[[float], None] = time.sleep) -> str:
    """Returns a one-line outcome."""
    write = Writer(request, dry_run)
    app_id = beta.first_id(*request("GET", query("/v1/apps", **{"filter[bundleId]": beta.BUNDLE_ID}), None),
                           f"app {beta.BUNDLE_ID}")

    def list_versions() -> list[dict]:
        return ok(*request("GET", query(f"/v1/apps/{app_id}/appStoreVersions",
                                        **{"filter[platform]": "IOS", "limit": "50"}), None),
                  "listing App Store versions").get("data") or []

    def submissions_in(states: str) -> list[dict]:
        return ok(*request("GET", query("/v1/reviewSubmissions", **{
            "filter[app]": app_id, "filter[platform]": "IOS", "filter[state]": states}), None),
            "listing review submissions").get("data") or []

    versions = list_versions()
    for item in versions:
        if item["attributes"].get("versionString") == version and state_of(item) in SUBMITTED:
            return f"version {version} is already {state_of(item)}; nothing to do"
    build_id = beta.wait_for_build(request, app_id, version, build, timeout, sleep)

    if withdraw:
        for submission in submissions_in(IN_REVIEW):
            write("PATCH", f"/v1/reviewSubmissions/{submission['id']}",
                  {"data": {"type": "reviewSubmissions", "id": submission["id"], "attributes": {"canceled": True}}},
                  f"withdraw review submission {submission['id']} ({submission['attributes']['state']})")
            if dry_run:
                return f"dry run: {version} build {build} would replace the withdrawn version"
            # Apple takes a moment to hand the version back.
            for _ in range(60):
                versions = list_versions()
                if any(state_of(item) in EDITABLE for item in versions):
                    break
                sleep(10)
            else:
                raise fail("the withdrawn version is still not editable; look in App Store Connect")

    editable = [item for item in versions if state_of(item) in EDITABLE]
    if len(editable) > 1:
        raise fail(f"more than one editable version: {[i['attributes'].get('versionString') for i in editable]}")

    attrs = {"versionString": version, "releaseType": "AFTER_APPROVAL"}
    if editable:
        version_id = editable[0]["id"]
        old = editable[0]["attributes"]
        print(f"asc-app-store: open version {old.get('versionString')} ({state_of(editable[0])}), "
              f"release type {old.get('releaseType')}", flush=True)
        if old.get("versionString") != version or old.get("releaseType") != "AFTER_APPROVAL":
            write("PATCH", f"/v1/appStoreVersions/{version_id}",
                  {"data": {"type": "appStoreVersions", "id": version_id, "attributes": attrs}},
                  f"set the open version to {version}, AFTER_APPROVAL")
    else:
        created = write("POST", "/v1/appStoreVersions",
                        {"data": {"type": "appStoreVersions", "attributes": {"platform": "IOS", **attrs},
                                  "relationships": {"app": {"data": {"type": "apps", "id": app_id}}}}},
                        f"create version {version}, AFTER_APPROVAL")
        version_id = created["data"]["id"]

    write("PATCH", f"/v1/appStoreVersions/{version_id}/relationships/build",
          {"data": {"type": "builds", "id": build_id}}, f"attach build {version} ({build})")

    if whats_new and version_id != "dry-run":
        localizations = ok(*request("GET", f"/v1/appStoreVersions/{version_id}/appStoreVersionLocalizations", None),
                           "listing localizations").get("data") or []
        for loc in localizations:
            write("PATCH", f"/v1/appStoreVersionLocalizations/{loc['id']}",
                  {"data": {"type": "appStoreVersionLocalizations", "id": loc["id"],
                            "attributes": {"whatsNew": whats_new}}},
                  f"set What's New ({loc['attributes'].get('locale')})")

    submissions = submissions_in(OPEN_SUBMISSION)
    busy = [s for s in submissions if s["attributes"].get("state") in IN_REVIEW.split(",")]
    if busy:
        raise fail(f"review submission {busy[0]['id']} is already {busy[0]['attributes']['state']}; "
                   "pass --withdraw to replace it")
    if submissions:
        submission_id = submissions[0]["id"]
        print(f"asc-app-store: using review submission {submission_id} "
              f"({submissions[0]['attributes'].get('state')})", flush=True)
        items = ok(*request("GET", query(f"/v1/reviewSubmissions/{submission_id}/items",
                                         include="appStoreVersion"), None), "listing submission items")
        linked = [((item.get("relationships") or {}).get("appStoreVersion") or {}).get("data") or {}
                  for item in (items or {}).get("data") or []]
        has_version = any(data.get("id") == version_id for data in linked)
    else:
        created = write("POST", "/v1/reviewSubmissions",
                        {"data": {"type": "reviewSubmissions", "attributes": {"platform": "IOS"},
                                  "relationships": {"app": {"data": {"type": "apps", "id": app_id}}}}},
                        "create a review submission")
        submission_id, has_version = created["data"]["id"], False

    if not has_version:
        write("POST", "/v1/reviewSubmissionItems",
              {"data": {"type": "reviewSubmissionItems", "relationships": {
                  "reviewSubmission": {"data": {"type": "reviewSubmissions", "id": submission_id}},
                  "appStoreVersion": {"data": {"type": "appStoreVersions", "id": version_id}}}}},
              f"add version {version} to the review submission")
    write("PATCH", f"/v1/reviewSubmissions/{submission_id}",
          {"data": {"type": "reviewSubmissions", "id": submission_id, "attributes": {"submitted": True}}},
          "submit for App Store review")
    if dry_run:
        return f"dry run: version {version} build {build} not submitted"
    status, body = request("GET", f"/v1/appStoreVersions/{version_id}", None)
    state = state_of((body or {}).get("data") or {}) if status == 200 else "unknown"
    return f"version {version} build {build} submitted; App Store state {state}"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Submit a processed iOS build for App Store review.")
    parser.add_argument("--key-file", required=True)
    parser.add_argument("--version", required=True, help="CFBundleShortVersionString, e.g. 3.66.0")
    parser.add_argument("--build", required=True, help="CFBundleVersion (the release-ios run number)")
    parser.add_argument("--whats-new", default=None, help="What's New text for every localization")
    parser.add_argument("--withdraw", action="store_true", help="take another version out of review first")
    parser.add_argument("--dry-run", action="store_true", help="read state and print changes only")
    args = parser.parse_args(argv)
    key_id, issuer = os.environ.get("ASC_API_KEY"), os.environ.get("ASC_API_ISSUER")
    if not key_id or not issuer:
        raise fail("ASC_API_KEY and ASC_API_ISSUER are required")
    with open(args.key_file) as handle:
        bearer = beta.renewed_token(key_id, issuer, handle.read())
    print(f"asc-app-store: {submit(beta.http(bearer), args.version, args.build, args.whats_new, args.dry_run, args.withdraw)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
