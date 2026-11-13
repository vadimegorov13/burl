#!/bin/bash
# Checks this Mac has what building Burl needs.
ok() { printf "  ✓ %s\n" "$*"; }
bad() { printf "  ✗ %s\n" "$*"; FAILED=1; }
FAILED=0
echo "Burl: build check"
command -v git >/dev/null && ok "git $(git --version | cut -d' ' -f3)" || bad "git (xcode-select --install)"
xcode-select -p >/dev/null 2>&1 && ok "Command Line Tools ($(xcode-select -p))" || bad "Command Line Tools: xcode-select --install"
command -v node >/dev/null && ok "node $(node --version)" || bad "node (brew install node)"
command -v cargo >/dev/null && ok "$(cargo --version)" || bad "Rust (brew install rustup && rustup-init)"
for t in aarch64-apple-darwin x86_64-apple-darwin; do
  rustup target list --installed 2>/dev/null | grep -q "^$t$" && ok "Rust target $t" || bad "Rust target $t: rustup target add $t"
done
[[ -d node_modules/@tauri-apps/cli ]] && ok "Tauri CLI (npm)" || bad "JavaScript tools: npm install"
command -v rsvg-convert >/dev/null && ok "rsvg-convert (for make icon)" || echo "  · rsvg-convert missing (only needed for make icon: brew install librsvg)"
[[ -f "$HOME/.config/mac-utilities/burl-updater-key" ]] && ok "update signing key" || echo "  · no update signing key at ~/.config/mac-utilities/burl-updater-key (only needed for make dist)"
[[ -d ../suite-kit || -d ../../suite-kit ]] && ok "suite-kit next to this repository or its product folder (licence keys)" || echo "  · suite-kit not found next to this repository or its product folder (only needed for make beta-key)"
exit $FAILED
