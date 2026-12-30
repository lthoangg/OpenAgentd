#!/usr/bin/env bash
# Build the speech engine the web UI ships (web/src/lib/voice/engine/):
# TinyASR (https://github.com/dkaraush/tinyasr, Apache-2.0) from a pinned
# commit, compiled to WebAssembly, gzipped, with its SHA-256 beside it.
#
#   scripts/build_tinyasr_wasm.sh           # build and replace the engine
#   scripts/build_tinyasr_wasm.sh --check   # build and compare, change nothing
#
# Plain SIMD only: WebKit, which draws the macOS and iOS apps, refuses relaxed
# SIMD, and threads need cross-origin isolation, which would break the
# Preview tab's frames. Needs git, gzip and a Rust toolchain with the wasm32
# target; the same bytes come out only with the same RUST_TOOLCHAIN.
set -euo pipefail

REV=c2e03f26442ab2e4b9e14c3919a85eede2f86d84
RUST_TOOLCHAIN=1.98.1
OUT="$(cd "$(dirname "$0")/.." && pwd)/web/src/lib/voice/engine"

# A fixed folder: its name goes into the crate's hash, and so into the bytes.
work=/tmp/openagentd-tinyasr-wasm
mkdir "$work" || { echo "$work exists: another build runs, or remove it." >&2; exit 1; }
trap 'rm -rf "$work"' EXIT

# The repository also holds over a gigabyte of models: take the sources only.
git init -q "$work/src"
git -C "$work/src" remote add origin https://github.com/dkaraush/tinyasr
git -C "$work/src" config core.sparseCheckout true
printf '/src/\n/include/\n/web/wasm/\n/Cargo.toml\n/LICENSE\n' > "$work/src/.git/info/sparse-checkout"
git -C "$work/src" fetch -q --depth 1 --filter=blob:none origin "$REV"
git -C "$work/src" checkout -q FETCH_HEAD

rustup target add --toolchain "$RUST_TOOLCHAIN" wasm32-unknown-unknown
# No checkout or toolchain path of the building machine in a published file.
export RUSTFLAGS="-C target-feature=+simd128 -C strip=symbols --remap-path-prefix=$work=/build --remap-path-prefix=${CARGO_HOME:-$HOME/.cargo}=/cargo --remap-path-prefix=$(rustc "+$RUST_TOOLCHAIN" --print sysroot)=/rust"
(cd "$work/src/web/wasm" && cargo "+$RUST_TOOLCHAIN" build --release --target wasm32-unknown-unknown --target-dir "$work/target")

wasm="$work/target/wasm32-unknown-unknown/release/tinyasr_web.wasm"
if grep -aqF "$HOME" "$wasm"; then
  echo "The engine names a path of this machine; not using it." >&2
  exit 1
fi
sum="$(shasum -a 256 "$wasm" | cut -d' ' -f1)"

if [ "${1:-}" = "--check" ]; then
  want="$(cut -d' ' -f1 "$OUT/tinyasr.wasm.sha256")"
  [ "$sum" = "$want" ] || { echo "Built $sum, checked in $want." >&2; exit 1; }
  echo "The checked-in engine is this build ($sum)."
  exit 0
fi

mkdir -p "$OUT"
# Not named .gz: static servers then send it as a compressed transfer, and the
# page unpacks it twice.
gzip -9nc "$wasm" > "$OUT/tinyasr.bin"
echo "$sum  tinyasr.wasm" > "$OUT/tinyasr.wasm.sha256"
cp "$work/src/LICENSE" "$OUT/LICENSE-tinyasr.txt"
echo "Wrote $OUT ($sum)."
