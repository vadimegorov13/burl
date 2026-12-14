#!/bin/bash
# Checks this computer has what building Burl needs (macOS, Linux, or Windows in Git Bash).
ok() { printf "  ✓ %s\n" "$*"; }
bad() { printf "  ✗ %s\n" "$*"; FAILED=1; }
note() { printf "  · %s\n" "$*"; }
FAILED=0
case "$(uname -s)" in
  Darwin) OS=macos ;;
  Linux) OS=linux ;;
  MINGW* | MSYS* | CYGWIN*) OS=windows ;;
  *) OS=other ;;
esac
echo "Burl: build check ($OS)"
PREREQS="https://tauri.app/start/prerequisites/"
case $OS in
  macos) GIT_HINT="xcode-select --install" ;;
  windows) GIT_HINT="https://git-scm.com/download/win" ;;
  *) GIT_HINT="your package manager, e.g. sudo apt install git" ;;
esac
command -v git >/dev/null && ok "git $(git --version | cut -d' ' -f3)" || bad "git ($GIT_HINT)"
command -v node >/dev/null && ok "node $(node --version)" || bad "node 22 or later (https://nodejs.org)"
command -v cargo >/dev/null && ok "$(cargo --version)" || bad "Rust (https://rustup.rs)"
[[ -d node_modules/@tauri-apps/cli ]] && ok "Tauri CLI (npm)" || bad "JavaScript tools: npm install"
case $OS in
  macos)
    xcode-select -p >/dev/null 2>&1 && ok "Command Line Tools ($(xcode-select -p))" || bad "Command Line Tools: xcode-select --install"
    for t in aarch64-apple-darwin x86_64-apple-darwin; do
      rustup target list --installed 2>/dev/null | grep -q "^$t$" && ok "Rust target $t" || bad "Rust target $t: rustup target add $t (only for the universal make app)"
    done
    [[ -f "$HOME/.config/mac-utilities/burl-updater-key" ]] && ok "update signing key" || note "no update signing key at ~/.config/mac-utilities/burl-updater-key (only needed for make dist)"
    ;;
  linux)
    for lib in webkit2gtk-4.1 dbus-1 librsvg-2.0; do
      pkg-config --exists "$lib" 2>/dev/null && ok "$lib" || bad "$lib development files (see $PREREQS)"
    done
    ;;
  windows)
    note "Windows needs the Microsoft C++ Build Tools and WebView2 (see $PREREQS)"
    ;;
esac
command -v rsvg-convert >/dev/null && ok "rsvg-convert (for make icon)" || note "rsvg-convert missing (only needed for make icon)"
exit $FAILED
