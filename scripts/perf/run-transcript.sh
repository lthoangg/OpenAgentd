#!/usr/bin/env bash
# Long-chat benchmark (transcript_measure.mjs) of the production web bundle of
# one or two checkouts, against one isolated release backend.
#   scripts/perf/run-transcript.sh <repo-root>[=label] [<repo-root>[=label]]
# Starts the drive sandbox on its own ports and folder, seeds three sessions
# straight into its database (appv3/crates/db/tests/seed_transcript.rs):
# 2,000 turns read in the detailed transcript, the same read in the simple
# one with folds opened on the way, and one prompt answered by 1,000 tool
# calls. Then builds and serves each checkout's web/dist and measures.
# TURNS and STEPS change the sizes; RUNS, MATCH, BACK_LIMIT_S, SCROLL
# (jump, the default, or read: gestures all the way back, minutes per case)
# and GESTURES pass through to transcript_measure.mjs.
set -euo pipefail
repo="$(cd "$(dirname "$0")/../.." && pwd)"
here="$repo/scripts/perf"
drive="$repo/.agents/skills/oad/drive/scripts/drive.sh"
if [ $# -lt 1 ] || [ $# -gt 2 ]; then sed -n '2,12p' "$0" >&2; exit 1; fi
export DRIVE_DIR="${OAD_PERF_SANDBOX:-/tmp/oad-perf-transcript}" API_PORT=8797 MODEL_PORT=8798 WEB_PORT=5206
export DRIVE_PROFILE=release DRIVE_STUB_ARGS="--reply-chars 20000"
port=5207
out="${OAD_PERF_DIR:-/tmp/oadperf}"
mkdir -p "$out"

pids=""
cleanup() {
  for pid in $pids; do
    pkill -P "$pid" 2>/dev/null || true
    kill "$pid" 2>/dev/null || true
  done
  "$drive" down >/dev/null 2>&1 || true
}
trap cleanup EXIT

"$drive" up >&2
seed() {
  (cd "$repo/appv3" && OAD_SEED_DB="$DRIVE_DIR/data/openagentd.db" OAD_SEED_WS="$DRIVE_DIR/code/demo" \
    OAD_SEED_SHAPE="$1" OAD_SEED_TURNS="$2" OAD_SEED_TITLE="$3" \
    cargo test -q --release -p appv3-db --test seed_transcript -- --ignored --nocapture 2>/dev/null) | sed -n 's/^SEEDED id=//p'
}
echo "[perf] seeding the long sessions" >&2
chat="$(seed chat "${TURNS:-2000}" "Long chat detailed")"
reader="$(seed chat "${TURNS:-2000}" "Long chat simple")"
huge="$(seed huge "${STEPS:-1000}" "One huge turn")"
[ -n "$chat" ] && [ -n "$reader" ] && [ -n "$huge" ] || { echo "run-transcript: seeding failed" >&2; exit 1; }
cases="[{\"name\":\"chat detailed\",\"id\":\"$chat\",\"style\":\"detailed\",\"stream\":true},{\"name\":\"chat simple, folds opened\",\"id\":\"$reader\",\"style\":\"reader\",\"openFolds\":true,\"stream\":true},{\"name\":\"huge turn detailed\",\"id\":\"$huge\",\"style\":\"detailed\"}]"
[ -d "$repo/scripts/readme-shots/node_modules/playwright" ] || (cd "$repo/scripts/readme-shots" && bun install --silent)

targets=""
for arg in "$@"; do
  tree="$(cd "${arg%%=*}" && pwd)"
  label="${arg#*=}"
  [ "$label" != "$arg" ] || label="$(git -C "$tree" rev-parse --short HEAD)"
  echo "[perf] building the web bundle of $tree" >&2
  (cd "$tree/web" && bun install --frozen-lockfile >/dev/null && bun run build >/dev/null) \
    || { echo "run-transcript: the web build failed in $tree" >&2; exit 1; }
  (cd "$tree/web" && VITE_API_PROXY_TARGET="http://127.0.0.1:$API_PORT" exec bun x vite preview --port "$port" --strictPort >/dev/null 2>&1) &
  pids="$pids $!"
  for _ in $(seq 1 300); do curl -sf "http://localhost:$port/" >/dev/null && break; sleep 0.2; done
  targets="${targets:+$targets,}$label=http://localhost:$port"
  port=$((port + 1))
done

ROOT="$repo" TARGETS="$targets" API="http://127.0.0.1:$API_PORT/api" CASES="$cases" \
  OUT="$out/transcript-$(date +%Y%m%d-%H%M%S).json" bun "$here/transcript_measure.mjs"
