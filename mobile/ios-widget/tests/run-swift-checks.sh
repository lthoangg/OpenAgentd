#!/usr/bin/env bash
# Compiles the Keychain write order, the Show Previews rule, the foreground
# push rule, the notification actions and the home-screen widgets' rules (snapshot decoding, pills,
# redraws, links, push patches) for macOS and checks them. macOS only.
set -euo pipefail
cd "$(dirname "$0")"
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
swiftc -parse-as-library -O ../App/KeychainWrite.swift ../App/ForegroundPush.swift ../NotificationService/PreviewPolicy.swift \
  ../Shared/WidgetSnapshot.swift ../Shared/WidgetRules.swift ../Shared/NotificationActions.swift \
  WidgetChecks.swift NotificationActionChecks.swift SwiftChecks.swift -o "$out/swift-checks"
"$out/swift-checks"
