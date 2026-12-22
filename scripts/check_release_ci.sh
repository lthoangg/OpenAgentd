#!/bin/sh
# check_release_ci.sh — refuse to release a commit whose CI did not pass.
#
# release.yml, release-desktop.yml and release-ios.yml start by manual
# dispatch and never looked at CI; three past releases were cut on commits
# whose backend run failed. Each of the three calls this script in its
# first job, before any build.
#
# For the commit to check (an argument, or the checked-out HEAD — the merge
# commit; GITHUB_SHA is not used because a tag dispatch may report
# something else) it requires the newest push run of appv3.yml, web.yml and
# tauri.yml to have concluded successfully. Those workflows run on push to
# main with path filters and cancel-in-progress, so:
#
#   - a push run exists for the commit: it must have concluded success. A
#     quick second push cancels an in-progress run, so "cancelled" is a
#     refusal with rerun instructions, never a pass.
#   - no run for the commit: the workflow's path filters skipped it. A
#     commit that changed one of the workflow's paths always gets a run
#     (cancelled or not), so a missing run means the commit changed
#     nothing the workflow covers — a version bump touches every filter.
#     Then the newest push run on main decides: older than the commit and
#     successful, the workflow's paths are unchanged since it ran and its
#     result still covers the commit (allowed, with a note); failed, or
#     newer than the commit (a dispatch on a stale main), refused.
#
# Usage: scripts/check_release_ci.sh [commit]
set -eu

WORKFLOWS="appv3.yml web.yml tauri.yml"

usage() {
    cat <<'EOF'
Usage: scripts/check_release_ci.sh [commit]

Refuse unless the newest push run of appv3.yml, web.yml and tauri.yml
succeeded for <commit> (the checked-out HEAD by default). The rules are
described at the top of this file.
EOF
}

case "${1:-}" in
    -h|--help)
        usage
        exit 0
        ;;
esac
if [ $# -gt 1 ]; then
    echo "error: expected at most one argument" >&2
    usage >&2
    exit 2
fi

COMMIT=${1:-$(git rev-parse HEAD)}

errors=""
fail() {
    errors="${errors}error: $1
"
}

# json_field FIELD JSON: one field of the first element of a JSON array.
json_field() {
    FIELD=$1 RUNS_JSON=$2 python3 - <<'PY'
import json, os

data = json.loads(os.environ["RUNS_JSON"])
if isinstance(data, list):
    data = data[0] if data else {}
value = data.get(os.environ["FIELD"])
print("" if value is None else value)
PY
}

short() {
    printf '%s' "$1" | cut -c1-7
}

for wf in $WORKFLOWS; do
    runs=$(gh run list --workflow "$wf" --event push --commit "$COMMIT" --limit 1 \
        --json databaseId,status,conclusion,headSha,url)
    if [ "$runs" != "[]" ] && [ -n "$runs" ]; then
        id=$(json_field databaseId "$runs")
        status=$(json_field status "$runs")
        conclusion=$(json_field conclusion "$runs")
        url=$(json_field url "$runs")
        if [ "$status" != "completed" ]; then
            fail "$wf: run $id for $(short "$COMMIT") is still $status. Wait for it to finish (gh run watch $id), then release."
            continue
        fi
        case "$conclusion" in
            success)
                continue
                ;;
            failure|timed_out)
                fail "$wf: run $id for $(short "$COMMIT") concluded $conclusion ($url). Fix the failure, rerun the workflow on main (gh run rerun $id), and release from the fixed commit."
                ;;
            cancelled)
                fail "$wf: run $id for $(short "$COMMIT") was cancelled ($url); a newer push to main cancels an in-progress run. Rerun it (gh run rerun $id), wait for it to pass, then release."
                ;;
            *)
                fail "$wf: run $id for $(short "$COMMIT") concluded ${conclusion:-unknown}; the release needs a successful run ($url)."
                ;;
        esac
        continue
    fi

    # No run for this commit: the newest push run on main decides (see the
    # rules at the top of this file).
    newest=$(gh run list --workflow "$wf" --event push --branch main --limit 1 \
        --json databaseId,status,conclusion,headSha)
    if [ "$newest" = "[]" ] || [ -z "$newest" ]; then
        fail "$wf has no push runs on main at all; $(short "$COMMIT") was never tested by it."
        continue
    fi
    noid=$(json_field databaseId "$newest")
    nstatus=$(json_field status "$newest")
    nconclusion=$(json_field conclusion "$newest")
    nsha=$(json_field headSha "$newest")
    if git merge-base --is-ancestor "$nsha" "$COMMIT"; then
        # The newest run predates the commit: the workflow's paths did not
        # change in it (a change would have started a run), so a successful
        # run still covers the release commit.
        if [ "$nconclusion" = "success" ]; then
            echo "$wf did not run for $(short "$COMMIT") (its path filters skip this commit); the older run $noid ($(short "$nsha")) passed and covers it."
        else
            fail "$wf did not run for $(short "$COMMIT") and its newest run $noid ($(short "$nsha")) concluded ${nconclusion:-$nstatus}. Rerun $wf on main so the release commit is covered."
        fi
    elif git merge-base --is-ancestor "$COMMIT" "$nsha"; then
        fail "$wf has no run for the release commit $(short "$COMMIT") and main has moved past it (newest run $noid is at $(short "$nsha")). Dispatch the release from the current main tip, or rerun $wf for this commit."
    else
        fail "$wf cannot relate its newest run ($noid at $(short "$nsha")) to the release commit $(short "$COMMIT"). Rerun $wf on main."
    fi
done

if [ -n "$errors" ]; then
    printf '%s' "$errors" >&2
    exit 1
fi

echo "CI gate passed: $(short "$COMMIT") is covered by successful runs of $WORKFLOWS."
