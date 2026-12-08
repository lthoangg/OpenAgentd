#!/usr/bin/env python3
"""Print the build number for a local TestFlight Internal upload.

Run by ``ios-testflight.sh`` before it builds. CI's Public Beta runs number
their builds by run number (68, 69, 70…), and Apple wants every build of a
version higher than the last. A local build takes the next sub-number of the
highest build of the app (69.1, then 69.2…): after every build so far and
before CI's next run.

It also refuses a version Apple already approved for the App Store: that
version's train is closed and any upload of it is rejected.

Usage:
  asc-next-build.py --key-file AuthKey_<id>.p8 --version 3.68.0

Environment: ASC_API_KEY (key id) and ASC_API_ISSUER (issuer id).
Needs ``pyjwt[crypto]``. Reads only.
"""

from __future__ import annotations

import argparse
import importlib.util
import os
import sys
from pathlib import Path
from typing import Any, Callable, Iterable

_spec = importlib.util.spec_from_file_location("asc_public_beta", Path(__file__).with_name("asc-public-beta.py"))
assert _spec is not None and _spec.loader is not None
_asc = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_asc)

Request = Callable[[str, str, Any], tuple[int, Any]]

# App Store states from approval on: the version's train no longer takes builds.
APPROVED = {
    "PENDING_APPLE_RELEASE",
    "PENDING_DEVELOPER_RELEASE",
    "PROCESSING_FOR_APP_STORE",
    "PROCESSING_FOR_DISTRIBUTION",
    "READY_FOR_SALE",
    "READY_FOR_DISTRIBUTION",
    "REPLACED_WITH_NEW_VERSION",
    "REMOVED_FROM_SALE",
    "DEVELOPER_REMOVED_FROM_SALE",
}


def _parts(build: str) -> tuple[int, ...]:
    return tuple(int(part) for part in build.split("."))


def next_local_build(builds: Iterable[str]) -> str:
    """``<highest whole build>.<one more than its highest sub-number>``."""
    numbers = [_parts(b) for b in builds if b.replace(".", "").isdigit()]
    if not numbers:
        return "1.1"
    top = max(numbers)
    whole = top[0]
    sub = max((n[1] if len(n) > 1 else 0) for n in numbers if n[0] == whole)
    return f"{whole}.{sub + 1}"


def train_closed(states: Iterable[str]) -> bool:
    return any(state in APPROVED for state in states)


def plan(request: Request, version: str) -> str:
    """The build number for an upload of ``version``; exits if Apple would refuse it."""
    app_id = _asc.first_id(*request("GET", _asc.query("/v1/apps", **{"filter[bundleId]": _asc.BUNDLE_ID}), None), f"app {_asc.BUNDLE_ID}")
    status, body = request("GET", _asc.query(f"/v1/apps/{app_id}/appStoreVersions", **{
        "filter[versionString]": version, "fields[appStoreVersions]": "versionString,appStoreState",
    }), None)
    if status != 200:
        raise SystemExit(f"asc-next-build: error: could not read App Store versions (HTTP {status}): {body}")
    states = [v["attributes"]["appStoreState"] for v in body["data"] if v["attributes"]["versionString"] == version]
    if train_closed(states):
        raise SystemExit(f"asc-next-build: error: {version} is on the App Store, so Apple takes no more builds of it. "
                         "Build as the next version (VERSION=…) or bump it (scripts/bump_version.sh).")
    status, body = request("GET", _asc.query("/v1/builds", **{
        "filter[app]": app_id, "sort": "-uploadedDate", "limit": "200", "fields[builds]": "version",
    }), None)
    if status != 200:
        raise SystemExit(f"asc-next-build: error: could not read builds (HTTP {status}): {body}")
    return next_local_build(b["attributes"]["version"] for b in body["data"])


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Print the build number for a local TestFlight upload.")
    parser.add_argument("--key-file", required=True)
    parser.add_argument("--version", required=True, help="CFBundleShortVersionString, e.g. 3.68.0")
    args = parser.parse_args(argv)
    key_id, issuer = os.environ.get("ASC_API_KEY"), os.environ.get("ASC_API_ISSUER")
    if not key_id or not issuer:
        raise SystemExit("asc-next-build: error: ASC_API_KEY and ASC_API_ISSUER are required")
    with open(args.key_file) as handle:
        bearer = _asc.renewed_token(key_id, issuer, handle.read())
    print(plan(_asc.http(bearer), args.version))
    return 0


if __name__ == "__main__":
    sys.exit(main())
