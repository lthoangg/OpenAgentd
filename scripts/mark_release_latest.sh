#!/bin/sh
# mark_release_latest.sh — make a version release GitHub's "latest" only
# when its full asset set is on the release.
#
# ``gh release create`` marks a release latest at once, and install.sh,
# install.ps1, ``agentd upgrade`` and the Homebrew formula all resolve
# releases/latest. release.yml and release-desktop.yml publish into one
# v<X.Y.Z> release in either order, so each creates the release with
# ``--latest=false`` and calls this script after its uploads: the workflow
# whose assets complete the set is the one that marks it latest.
#
# The full set (the exact names the two workflows attach):
#
#   openagentd-<v>-<rust target>.tar.gz|.zip and each .sha256
#     (aarch64-apple-darwin, x86_64-unknown-linux-gnu,
#      aarch64-unknown-linux-gnu, x86_64-pc-windows-msvc)
#   OpenAgentd_<v>_aarch64.dmg                  (macOS installer)
#   OpenAgentd_<v>_x64_en-US.msi and its .sha256
#   OpenAgentd_<v>_amd64.deb and its .sha256
#
# The .dmg carries no checksum of its own (the release writes none; the
# cask hashes it and Gatekeeper verifies the signature), and the macOS
# updater archive OpenAgentd.app.tar.gz ships in the same artifact as the
# .dmg. Incomplete sets (a CLI-only publish, a ``platform: windows`` run)
# exit 0 without marking: that is the expected state of the workflow that
# finishes first, not an error. Rerunning is harmless, and a release older
# than the current latest never takes over. A current latest that is not a
# plain v<X.Y.Z> tag cannot be compared: the script warns, does not mark
# and exits 0 — after the uploads are done a failure here would only add
# noise, and the decision belongs to a person. The rolling latest-desktop /
# latest-android releases are refused: the updater reads them and they
# must never become "latest".
#
# Usage: scripts/mark_release_latest.sh v<X.Y.Z>
set -eu

usage() {
    cat <<'EOF'
Usage: scripts/mark_release_latest.sh v<X.Y.Z>

Mark the release latest only when its full asset set (CLI archives with
checksums, macOS/Windows/Linux installers) is present. See the comment at
the top of this file for the rules.
EOF
}

case "${1:-}" in
    -h|--help)
        usage
        exit 0
        ;;
esac
if [ $# -ne 1 ]; then
    echo "error: expected exactly one tag argument" >&2
    usage >&2
    exit 2
fi

TAG=$1
if ! printf '%s\n' "$TAG" | grep -Eq '^v[0-9]+\.[0-9]+\.[0-9]+$'; then
    echo "error: refusing to mark $TAG: only a plain v<X.Y.Z> release can become latest (the rolling latest-desktop and latest-android releases must not)" >&2
    exit 1
fi

VIEW=$(gh release view "$TAG" --json assets,isPrerelease,isDraft) || {
    echo "error: release $TAG not found; publish it first" >&2
    exit 1
}
LIST=$(gh release list --json tagName,isLatest --limit 30)

VERDICT=$(TAG=$TAG VIEW=$VIEW LIST=$LIST python3 - <<'PY'
import json
import os
import re
import sys

tag = os.environ["TAG"]
view = json.loads(os.environ["VIEW"])
list_ = json.loads(os.environ["LIST"])
version = tag[1:]

if view.get("isDraft"):
    print(f"FAIL: release {tag} is a draft")
    sys.exit()
if view.get("isPrerelease"):
    print(f"FAIL: release {tag} is a prerelease; only version releases can become latest")
    sys.exit()

assets = {a["name"] for a in view.get("assets", [])}
latest = next((r["tagName"] for r in list_ if r.get("isLatest")), None)

if latest == tag:
    print("SKIP: already latest")
    sys.exit()

required = []
for target, ext in (
    ("aarch64-apple-darwin", "tar.gz"),
    ("x86_64-unknown-linux-gnu", "tar.gz"),
    ("aarch64-unknown-linux-gnu", "tar.gz"),
    ("x86_64-pc-windows-msvc", "zip"),
):
    required.append(f"openagentd-{version}-{target}.{ext}")
    required.append(f"openagentd-{version}-{target}.{ext}.sha256")
required += [
    f"OpenAgentd_{version}_aarch64.dmg",
    f"OpenAgentd_{version}_x64_en-US.msi",
    f"OpenAgentd_{version}_x64_en-US.msi.sha256",
    f"OpenAgentd_{version}_amd64.deb",
    f"OpenAgentd_{version}_amd64.deb.sha256",
]
missing = [name for name in required if name not in assets]
if missing:
    print("SKIP: missing " + ", ".join(missing))
    sys.exit()


def parts(name):
    try:
        return tuple(int(p) for p in name.lstrip("v").split("."))
    except ValueError:
        return None


# Only a plain v<X.Y.Z> current latest can be compared with the tag.
VERSION_TAG = re.compile(r"v[0-9]+\.[0-9]+\.[0-9]+\Z")

if latest is not None:
    if not VERSION_TAG.match(latest):
        print(f"WARN: the current latest {latest} is not a plain v<X.Y.Z> tag; not marking {tag} and leaving latest as it is — resolve it by hand")
        sys.exit()
    newest, current = parts(latest), parts(tag)
    if newest is None or current is None:
        print(f"FAIL: the current latest {latest} is not a v<X.Y.Z> release; resolve it by hand")
        sys.exit()
    if newest > current:
        print(f"SKIP: {latest} is newer than {tag}; an older release must not take over")
        sys.exit()

print("MARK")
PY
)

case "$VERDICT" in
    MARK)
        gh release edit "$TAG" --latest
        echo "$TAG is now the latest release: its full asset set is present."
        ;;
    SKIP:*)
        echo "Not marking $TAG latest: ${VERDICT#SKIP: }"
        ;;
    WARN:*)
        echo "warning: ${VERDICT#WARN: }"
        ;;
    FAIL:*)
        echo "error: ${VERDICT#FAIL: }" >&2
        exit 1
        ;;
    *)
        echo "error: unexpected verdict from the asset check: $VERDICT" >&2
        exit 1
        ;;
esac
