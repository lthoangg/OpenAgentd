#!/usr/bin/env bash
#
# Build, sign and upload an iOS build to TestFlight Internal from this Mac.
# The Internal group has automatic distribution on, so testers get it once
# Apple has processed it (5–30 min). Public Beta builds stay in CI
# (release-ios.yml), from a release tag with an approval.
#
# Usage: make -C mobile ios-testflight   (or this script from anywhere)
#
# It builds the committed HEAD, never the working tree: a worktree under
# IOS_TESTFLIGHT_DIR is reset to HEAD and cleaned (keeping its Rust target
# and node_modules), then archived unsigned as CI's build job does. It asks
# App Store Connect for the build number (asc-next-build.py: 69.1 after CI's
# 69), signs with sign-ipa-appstore.sh, validates, and uploads.
#
# Environment:
#   ASC_API_KEY / ASC_API_ISSUER   App Store Connect key id (App Manager role)
#                                  and issuer id
#   API_PRIVATE_KEYS_DIR           folder with AuthKey_<ASC_API_KEY>.p8
#                                  (default ~/.appstoreconnect/private_keys)
#   IOS_PROFILE_APP_PATH / IOS_PROFILE_WIDGET_PATH / IOS_PROFILE_NOTIFICATIONS_PATH
#                                  the three App Store profiles
#   IOS_SIGNING_IDENTITY           keychain identity (default "Apple Distribution")
#   VERSION                        build as this version instead of
#                                  appv3/Cargo.toml's, e.g. the next one once
#                                  the current version is on the App Store;
#                                  the repository is not changed
#   IOS_BUILD_NUMBER               skip asking App Store Connect
#   IOS_TESTFLIGHT_DIR             work folder (default $TMPDIR/oad-ios-testflight)
#   DRY_RUN=1                      build, sign and validate; no upload
#
# Needs Xcode with the iOS 27 SDK, bun, xcodegen, CocoaPods, and the
# tauri-cli version the lockfile's tauri crate has.

set -euo pipefail

die() { echo "ios-testflight: error: $*" >&2; exit 1; }
log() { echo "ios-testflight: $*"; }

repo=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
work=${IOS_TESTFLIGHT_DIR:-${TMPDIR:-/tmp}/oad-ios-testflight}
keys=${API_PRIVATE_KEYS_DIR:-$HOME/.appstoreconnect/private_keys}
export IOS_SIGNING_IDENTITY=${IOS_SIGNING_IDENTITY:-Apple Distribution}
# Apple rejects an upload built with an older SDK (ITMS-90725).
MIN_IOS_SDK=27

# ── Check everything before the 20-minute build ────────────────────────────
: "${ASC_API_KEY:?ASC_API_KEY is required (App Store Connect key id)}"
: "${ASC_API_ISSUER:?ASC_API_ISSUER is required (App Store Connect issuer id)}"
key_file="$keys/AuthKey_$ASC_API_KEY.p8"
[ -f "$key_file" ] || die "no $key_file (set API_PRIVATE_KEYS_DIR to the folder that holds it)"
for v in IOS_PROFILE_APP_PATH IOS_PROFILE_WIDGET_PATH IOS_PROFILE_NOTIFICATIONS_PATH; do
  [ -f "${!v:-}" ] || die "$v must name an App Store .mobileprovision file"
done
export IOS_PROFILE_APP_PATH IOS_PROFILE_WIDGET_PATH IOS_PROFILE_NOTIFICATIONS_PATH
security find-identity -v -p codesigning | grep -qF "\"$IOS_SIGNING_IDENTITY" \
  || die "no \"$IOS_SIGNING_IDENTITY\" signing identity in the keychain"
for tool in bun xcodegen pod xcrun cargo; do
  command -v "$tool" >/dev/null || die "$tool is not installed"
done
tauri_crate=$(awk '/^name = "tauri"$/ { getline; gsub(/"/, "", $3); print $3; exit }' "$repo/mobile/src-tauri/Cargo.lock")
tauri_cli=$(cargo tauri --version 2>/dev/null | awk '{ print $2 }') || true
[ "$tauri_cli" = "$tauri_crate" ] \
  || die "tauri-cli is ${tauri_cli:-missing}, the lockfile has tauri $tauri_crate (cargo install tauri-cli --version $tauri_crate --locked)"
sdk=$(xcrun --sdk iphoneos --show-sdk-version)
[ "${sdk%%.*}" -ge "$MIN_IOS_SDK" ] || die "Xcode has the iOS $sdk SDK; App Store Connect needs $MIN_IOS_SDK or later"

version=${VERSION:-$("$repo/scripts/release_version.sh")}
mkdir -p "$work"
if [ ! -x "$work/venv/bin/python" ]; then
  python3 -m venv "$work/venv"
  "$work/venv/bin/pip" install --quiet --disable-pip-version-check 'pyjwt[crypto]==2.10.1'
fi
build=${IOS_BUILD_NUMBER:-$("$work/venv/bin/python" "$repo/mobile/scripts/asc-next-build.py" --key-file "$key_file" --version "$version")}

sha=$(git -C "$repo" rev-parse HEAD)
[ -z "$(git -C "$repo" status --porcelain)" ] \
  || log "uncommitted changes are not in this build: it is HEAD ${sha:0:9}"
log "building $version ($build) from ${sha:0:9}"

# ── Archive HEAD unsigned, as CI's build job does ──────────────────────────
src="$work/src"
git -C "$repo" worktree prune
if [ -d "$src" ]; then
  git -C "$src" checkout --quiet --detach --force "$sha"
  git -C "$src" clean -ffdxq -e /mobile/src-tauri/target/ -e /web/node_modules/
else
  git -C "$repo" worktree add --quiet --detach "$src" "$sha"
fi
if [ -n "${VERSION:-}" ]; then
  python3 - "$src/mobile/src-tauri/tauri.conf.json" "$VERSION" <<'EOF'
import json, sys
path, version = sys.argv[1], sys.argv[2]
config = json.load(open(path))
config["version"] = version
json.dump(config, open(path, "w"), indent=2)
EOF
fi
bun install --cwd "$src/web" --frozen-lockfile
CI=true make -C "$src/mobile" ios-init
(cd "$src/mobile/src-tauri" && CI=true cargo tauri ios build --archive-only --no-sign --ci)

app="$src/mobile/src-tauri/gen/apple/build/openagentd-mobile_iOS.xcarchive/Products/Applications/OpenAgentd.app"
[ -d "$app" ] || die "no archived app at $app"
! codesign -dv "$app" 2>/dev/null || die "the archived app is signed; sign-ipa-appstore.sh must be the only signer"
plutil -extract NSFaceIDUsageDescription raw "$app/Info.plist" >/dev/null || die "the archived app has no NSFaceIDUsageDescription"
built=$(plutil -extract CFBundleShortVersionString raw "$app/Info.plist")
[ "$built" = "$version" ] || die "the archive is version $built, not $version"

# ── Sign, validate, upload ─────────────────────────────────────────────────
ipa="$work/OpenAgentd-$version-$build.ipa"
IOS_BUILD_NUMBER=$build "$src/mobile/scripts/sign-ipa-appstore.sh" "$app" "$ipa"
export API_PRIVATE_KEYS_DIR=$keys
xcrun altool --validate-app -f "$ipa" -t ios --apiKey "$ASC_API_KEY" --apiIssuer "$ASC_API_ISSUER"
if [ "${DRY_RUN:-0}" = 1 ]; then
  log "DRY_RUN: validated $ipa; not uploaded"
  exit 0
fi
xcrun altool --upload-app -f "$ipa" -t ios --apiKey "$ASC_API_KEY" --apiIssuer "$ASC_API_ISSUER"
log "uploaded $version ($build); TestFlight Internal has it once Apple processes it (5–30 min)"
