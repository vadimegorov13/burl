#!/bin/bash
# macOS only. Makes a Mac build of Burl that opens on any Mac without warnings,
# on this Mac, with your Developer ID:
#
#   1. builds the universal (Apple silicon + Intel) release .app, signed with your
#      Developer ID (hardened runtime)
#   2. notarizes the app with Apple and staples the ticket to it
#   3. puts it in a DMG (with an Applications shortcut), signs, notarizes and staples that
#   4. packs the app for the updater (Burl.app.tar.gz) and signs it with Burl's update key
#
# Releases for every system (and the update feed, latest.json) come from GitHub
# Actions (.github/workflows/release.yml); this is for a signed Mac build by hand,
# for example to check notarization before setting the Apple secrets there.
#
#   make dist                  (scripts/dist.sh)
#   SKIP_NOTARIZE=1 make dist  sign and package only, to check the steps before notarizing
#   ADHOC=1 make dist          no Developer ID at all: a dry run of every other step
#
# One-time setup (suite-kit's docs/DISTRIBUTION.md, "Releasing"):
#   - a "Developer ID Application" certificate in your login Keychain
#   - notary credentials: xcrun notarytool store-credentials burl-notary --apple-id <you> --team-id <TEAM>
#   - the update key: ~/.config/mac-utilities/burl-updater-key (made once with
#     `npx tauri signer generate`; its public half is in src-tauri/tauri.conf.json). Back it up.
#
# Output in dist/release/<version>/: Burl-<version>.dmg, Burl.app.tar.gz(.sig).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
NOTARY_PROFILE="${NOTARY_PROFILE:-burl-notary}"
KEY="${BURL_UPDATER_KEY:-$HOME/.config/mac-utilities/burl-updater-key}"

fail() { echo "error: $*" >&2; exit 1; }
step() { echo; echo "==> $*"; }
cd "$ROOT"

[[ "$(uname -s)" == "Darwin" ]] || fail "make dist is for macOS. Releases for every system come from GitHub Actions (.github/workflows/release.yml)."
VERSION=$(node -p "require('./src-tauri/tauri.conf.json').version")
echo "Burl $VERSION"

# ---- Check the setup before building anything -----------------------------
if [[ "${ADHOC:-0}" == "1" ]]; then
  IDENTITY="-"
  SKIP_NOTARIZE=1
  echo "Ad-hoc dry run: not signed with a Developer ID, not notarized."
else
  IDENTITY="${DEVELOPER_ID:-$(security find-identity -v -p codesigning | sed -n 's/.*"\(Developer ID Application: .*\)"/\1/p' | head -1)}"
  [[ -n "$IDENTITY" ]] || fail "No \"Developer ID Application\" certificate in your Keychain. Join the Apple Developer Program, then create one at developer.apple.com › Certificates (or run ADHOC=1 make dist for a dry run)."
  echo "Signing as: $IDENTITY"
fi
[[ -f "$KEY" ]] || fail "No update signing key at $KEY (restore it from your backup; a new one won't match the copies already out there)."
if [[ "${SKIP_NOTARIZE:-0}" != "1" ]]; then
  xcrun notarytool history --keychain-profile "$NOTARY_PROFILE" >/dev/null 2>&1 \
    || fail "No notary credentials named $NOTARY_PROFILE. Run once: xcrun notarytool store-credentials $NOTARY_PROFILE --apple-id <you> --team-id <TEAM> (with an app-specific password)."
fi
OUT="$ROOT/dist/release/$VERSION"
rm -rf "$OUT"
mkdir -p "$OUT"

# ---- 1. Build ---------------------------------------------------------------
step "Building the universal app"
export APPLE_SIGNING_IDENTITY="$IDENTITY"
export TAURI_SIGNING_PRIVATE_KEY="$KEY" TAURI_SIGNING_PRIVATE_KEY_PASSWORD="${TAURI_SIGNING_PRIVATE_KEY_PASSWORD:-}"
npx tauri build --target universal-apple-darwin --bundles app
BUILT="src-tauri/target/universal-apple-darwin/release/bundle/macos/Burl.app"
ditto "$BUILT" "$OUT/Burl.app"
APP="$OUT/Burl.app"
codesign --verify --deep --strict "$APP" || fail "The app's signature doesn't verify."
echo "Architectures: $(lipo -archs "$APP/Contents/MacOS/burl")"

# ---- 2. Notarize the app ----------------------------------------------------
if [[ "${SKIP_NOTARIZE:-0}" != "1" ]]; then
  step "Notarizing the app"
  ditto -c -k --keepParent "$APP" "$OUT/notarize.zip"
  xcrun notarytool submit "$OUT/notarize.zip" --keychain-profile "$NOTARY_PROFILE" --wait
  xcrun stapler staple "$APP"
  rm -f "$OUT/notarize.zip"
fi

# ---- 3. DMG -----------------------------------------------------------------
step "Making the DMG"
STAGE="$OUT/dmg"
mkdir -p "$STAGE"
ditto "$APP" "$STAGE/Burl.app"
ln -s /Applications "$STAGE/Applications"
DMG="$OUT/Burl-$VERSION.dmg"
hdiutil create -volname "Burl $VERSION" -srcfolder "$STAGE" -ov -format UDZO "$DMG" >/dev/null
rm -rf "$STAGE"
codesign --force --sign "$IDENTITY" "$DMG"
if [[ "${SKIP_NOTARIZE:-0}" != "1" ]]; then
  step "Notarizing the DMG"
  xcrun notarytool submit "$DMG" --keychain-profile "$NOTARY_PROFILE" --wait
  xcrun stapler staple "$DMG"
fi

# ---- 4. Update archive -----------------------------------------------------
step "Signing the update"
tar -czf "$OUT/Burl.app.tar.gz" -C "$OUT" Burl.app
env -u TAURI_SIGNING_PRIVATE_KEY npx tauri signer sign -f "$KEY" -p "${TAURI_SIGNING_PRIVATE_KEY_PASSWORD:-}" "$OUT/Burl.app.tar.gz" >/dev/null

step "Done"
cat <<MSG
  $DMG
  $OUT/Burl.app.tar.gz (+ .sig)

To ship it, put these in place of the Mac files in the draft release the Release
workflow made (github.com/vadimegorov13/burl/releases), and the .sig's contents in
the darwin entries of its latest.json. Simpler: set the Apple secrets for the
workflow (README, "Releasing") and let it sign and notarize.
MSG
