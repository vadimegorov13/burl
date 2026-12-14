#!/bin/bash
# macOS only. Builds the universal (Apple silicon + Intel) release Burl.app, signed ad hoc
# unless DEVELOPER_ID names a "Developer ID Application" certificate.
# The update archive (Burl.app.tar.gz + .sig) is signed with the update key when it's there.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
KEY="${BURL_UPDATER_KEY:-$HOME/.config/mac-utilities/burl-updater-key}"
ARGS=(build --target universal-apple-darwin --bundles "${BUNDLES:-app}")
if [[ -f "$KEY" ]]; then
  export TAURI_SIGNING_PRIVATE_KEY="$KEY"
  export TAURI_SIGNING_PRIVATE_KEY_PASSWORD="${TAURI_SIGNING_PRIVATE_KEY_PASSWORD:-}"
else
  # No update key: build without the update archive.
  ARGS+=(--config '{"bundle":{"createUpdaterArtifacts":false}}')
fi
if [[ -n "${DEVELOPER_ID:-}" ]]; then
  export APPLE_SIGNING_IDENTITY="$DEVELOPER_ID"
fi
npx tauri "${ARGS[@]}"
APP="src-tauri/target/universal-apple-darwin/release/bundle/macos/Burl.app"
echo
echo "Built $APP ($(lipo -archs "$APP/Contents/MacOS/burl"))"
