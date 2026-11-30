#!/usr/bin/env bash
# Viewer benchmark (viewers_measure.mjs): opening and scrolling big files and
# diffs, for one or two checkouts.
#   scripts/perf/run-viewers.sh <repo-root>[=label] [<repo-root>[=label]]
# Builds web/scripts/perf-viewers in each checkout (copying this checkout's
# page into one that has none, such as an older baseline), serves each build
# and measures. No backend: the page answers its own file request.
# RUNS and MATCH pass through to viewers_measure.mjs.
set -euo pipefail
repo="$(cd "$(dirname "$0")/../.." && pwd)"
here="$repo/scripts/perf"
if [ $# -lt 1 ] || [ $# -gt 2 ]; then sed -n '2,8p' "$0" >&2; exit 1; fi
out="${OAD_PERF_DIR:-/tmp/oadperf}"
mkdir -p "$out"
port=5297
pids=""
cleanup() { for pid in $pids; do pkill -P "$pid" 2>/dev/null || true; kill "$pid" 2>/dev/null || true; done; }
trap cleanup EXIT
[ -d "$repo/scripts/readme-shots/node_modules/playwright" ] || (cd "$repo/scripts/readme-shots" && bun install --silent)

targets=""
for arg in "$@"; do
  tree="$(cd "${arg%%=*}" && pwd)"
  label="${arg#*=}"
  [ "$label" != "$arg" ] || label="$(git -C "$tree" rev-parse --short HEAD)"
  if [ "$tree" != "$repo" ]; then
    rm -rf "$tree/web/scripts/perf-viewers"
    cp -R "$repo/web/scripts/perf-viewers" "$tree/web/scripts/perf-viewers"
  fi
  echo "[viewers] building the benchmark page of $tree" >&2
  (cd "$tree/web" && bun install --frozen-lockfile >/dev/null && bun x vite build --config scripts/perf-viewers/vite.config.ts >/dev/null) \
    || { echo "run-viewers: the build failed in $tree" >&2; exit 1; }
  (cd "$tree/web" && exec bun x vite preview --config scripts/perf-viewers/vite.config.ts --port "$port" --strictPort >/dev/null 2>&1) &
  pids="$pids $!"
  for _ in $(seq 1 150); do curl -sf "http://localhost:$port/scripts/perf-viewers/index.html" >/dev/null && break; sleep 0.2; done
  targets="${targets:+$targets,}$label=http://localhost:$port"
  port=$((port + 1))
done

ROOT="$repo" TARGETS="$targets" OUT="$out/viewers-$(date +%Y%m%d-%H%M%S).json" bun "$here/viewers_measure.mjs"
