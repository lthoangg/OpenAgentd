#!/usr/bin/env bash
# Approve a workflow run's pending environment deployments (release-macos,
# release-ios, testflight-internal) once its sign job is waiting for them.
#
#   scripts/release_approve.sh <run-id> [<run-id>...]
#
# Polls each run until it is waiting for approval, approves every pending
# environment, and exits. Exits non-zero if an approval fails, a run finishes
# without ever waiting, or nothing is pending after RELEASE_APPROVE_TIMEOUT
# seconds (default 5400). Only for runs the maintainer has approved.
set -euo pipefail

REPO=${RELEASE_APPROVE_REPO:-lthoangg/openagentd}
TIMEOUT=${RELEASE_APPROVE_TIMEOUT:-5400}
INTERVAL=${RELEASE_APPROVE_INTERVAL:-30}

if [ "$#" -eq 0 ]; then
    echo "usage: $0 <run-id> [<run-id>...]" >&2
    exit 2
fi

approve_run() {
    local run=$1 deadline=$((SECONDS + TIMEOUT))
    while [ "$SECONDS" -lt "$deadline" ]; do
        local pending id
        local -a ids=()
        pending=$(gh api "repos/$REPO/actions/runs/$run/pending_deployments" -q '.[].environment.id') || {
            echo "run $run: could not read pending deployments" >&2
            return 1
        }
        for id in $pending; do ids+=("$id"); done
        if [ "${#ids[@]}" -gt 0 ]; then
            local -a args=()
            for id in "${ids[@]}"; do args+=(-F "environment_ids[]=$id"); done
            local names
            names=$(gh api -X POST "repos/$REPO/actions/runs/$run/pending_deployments" "${args[@]}" \
                -f state=approved -f comment="Approved by maintainer for release" \
                -q '[.[].environment] | unique | join(", ")') || {
                echo "run $run: approval failed for environment(s) ${ids[*]}" >&2
                return 1
            }
            echo "run $run: approved ${names:-${ids[*]}}"
            return 0
        fi
        if [ "$(gh run view "$run" --repo "$REPO" --json status -q .status)" = completed ]; then
            echo "run $run: completed without waiting for approval" >&2
            return 1
        fi
        sleep "$INTERVAL"
    done
    echo "run $run: nothing pending after ${TIMEOUT}s" >&2
    return 1
}

status=0
for run in "$@"; do
    approve_run "$run" || status=1
done
exit "$status"
