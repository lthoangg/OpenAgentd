#!/bin/sh
# check_release_version.sh — require a run_id publish's run to carry the
# version being released.
#
# release-desktop.yml with ``run_id`` ships an earlier run's artifacts,
# but the version and the tag come from the dispatched checkout: artifacts
# built before a version bump would publish under the new tag and into the
# updater feed. The gate step in prepare calls this with the run's head
# commit and the dispatched version.
#
# The checkout holds one commit, so the version is read from that commit's
# appv3/Cargo.toml through the GitHub contents API — the same file and the
# same [workspace.package] version scripts/release_version.sh prints. An
# API error or an unreadable version refuses too.
#
# Usage: scripts/check_release_version.sh <commit> <expected-version>
set -eu

usage() {
    cat <<'EOF'
Usage: scripts/check_release_version.sh <commit> <expected-version>

Exit 0 only when appv3/Cargo.toml at <commit> (read through the GitHub
API) carries the [workspace.package] version <expected-version> (X.Y.Z).
EOF
}

case "${1:-}" in
    -h|--help)
        usage
        exit 0
        ;;
esac
if [ $# -ne 2 ]; then
    echo "error: expected exactly two arguments" >&2
    usage >&2
    exit 2
fi

COMMIT=$1
EXPECTED=$2
case "$COMMIT" in
    *[!0-9a-f]* | "")
        echo "error: commit must be a hex sha, got '$COMMIT'" >&2
        exit 2
        ;;
esac
if ! printf '%s' "$EXPECTED" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$'; then
    echo "error: expected-version must be X.Y.Z, got '$EXPECTED'" >&2
    exit 2
fi

CONTENT=$(gh api -H 'Accept: application/vnd.github.raw+json' \
    "repos/${GITHUB_REPOSITORY:?}/contents/appv3/Cargo.toml?ref=${COMMIT}") || {
    echo "error: cannot read appv3/Cargo.toml at ${COMMIT} through the GitHub API; refusing to publish a run_id whose version is unknown" >&2
    exit 1
}
VERSION=$(printf '%s\n' "$CONTENT" | sed -n '/^\[workspace.package\]/,/^\[/{s/^version = "\([^"]*\)".*/\1/p;}')
if [ -z "$VERSION" ]; then
    echo "error: appv3/Cargo.toml at ${COMMIT} carries no [workspace.package] version; refusing" >&2
    exit 1
fi
if [ "$VERSION" != "$EXPECTED" ]; then
    echo "error: the run's commit ${COMMIT} is version ${VERSION}, but this dispatch releases ${EXPECTED}: its artifacts would be published under v${EXPECTED} and into the updater feed. To republish that run, dispatch from its own tag (--ref v${VERSION}); to release ${EXPECTED}, dispatch without run_id." >&2
    exit 1
fi

echo "Version check passed: ${COMMIT} is version ${VERSION}."
