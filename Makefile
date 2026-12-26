# Shortcuts for the scripts in scripts/. Run `make` to see them all.
# macOS, Linux, and Windows with GNU make in Git Bash or MSYS2 (or run the commands
# under each target by hand; CONTRIBUTING.md lists them).

.DEFAULT_GOAL := help
.PHONY: help doctor setup run dev app install dist test test-ui test-rust probe harness icon clean mac-only

ifeq ($(OS),Windows_NT)
  PLATFORM := windows
else ifeq ($(shell uname -s),Darwin)
  PLATFORM := macos
else
  PLATFORM := linux
endif

TARGET := universal-apple-darwin
APP := src-tauri/target/$(TARGET)/release/bundle/macos/Burl.app
# Without the update key, builds skip the signed update archives.
NO_UPDATER := $(if $(TAURI_SIGNING_PRIVATE_KEY),,--config '{"bundle":{"createUpdaterArtifacts":false}}')

help:
	@echo "Burl ($(PLATFORM))"
	@echo ""
	@echo "  make doctor        check that this computer can build Burl"
	@echo "  make setup         install the JavaScript tools (and on macOS the Intel and Apple silicon Rust targets)"
	@echo "  make dev           run Burl from source (debug build)"
	@echo "  make app           release build: universal Burl.app on macOS; installers for this system elsewhere"
	@echo "  make test          all the tests (interface and Rust)"
	@echo "  make install       macOS: build it and put it in /Applications (quits and reopens Burl)"
	@echo "  make dist          macOS: signed, notarized DMG and update archive (Developer ID)"
	@echo "  make probe         macOS: checks in a hidden WebKit view (column highlights, the drag engine; needs swiftc)"
	@echo "  make harness       macOS and Linux: a debug build the test driver can control (scripts/drive.mjs)"
	@echo "  make icon          redraw the icon and the in-app mark"
	@echo "  make clean         delete build output"
	@echo ""
	@echo "Releases for every system are built by GitHub Actions (.github/workflows/release.yml)."

doctor:
	@scripts/doctor.sh

setup:
	npm install
ifeq ($(PLATFORM),macos)
	rustup target add aarch64-apple-darwin x86_64-apple-darwin
endif

dev:
	npx tauri dev

app:
ifeq ($(PLATFORM),macos)
	scripts/build-app.sh
else
	npx tauri build $(NO_UPDATER)
endif

mac-only:
ifneq ($(PLATFORM),macos)
	$(error This target is for macOS. On $(PLATFORM), use make app, or the installers from GitHub Releases)
endif

install: mac-only app
	scripts/install.sh "$(APP)"

dist: mac-only
	scripts/dist.sh

test: test-ui test-rust

test-ui:
	node --test tests/ui/*.mjs

# The Rust side embeds the built interface, so build it first.
test-rust:
	node build.mjs
	cd src-tauri && cargo test

# Needs macOS and swiftc, so it isn't part of `make test`. Nothing appears on screen.
probe: mac-only
	@mkdir -p dist/probe
	npx esbuild scripts/webkit-probe/drag.test.js --bundle --format=iife --target=safari15 --log-level=warning --outfile=dist/probe/drag.bundle.js
	npx esbuild scripts/webkit-probe/wiring.test.jsx --bundle --format=iife --target=safari15 --jsx=automatic --define:process.env.NODE_ENV=\"production\" --log-level=warning --outfile=dist/probe/wiring.bundle.js
	npx esbuild scripts/webkit-probe/motion.test.jsx --bundle --format=iife --target=safari15 --jsx=automatic --define:process.env.NODE_ENV=\"production\" --log-level=warning --outfile=dist/probe/motion.bundle.js
	npx esbuild scripts/webkit-probe/keys.test.jsx --bundle --format=iife --target=safari15 --jsx=automatic --define:process.env.NODE_ENV=\"production\" --log-level=warning --outfile=dist/probe/keys.bundle.js
	npx esbuild scripts/webkit-probe/lists.test.jsx --bundle --format=iife --target=safari15 --jsx=automatic --define:process.env.NODE_ENV=\"production\" --log-level=warning --outfile=dist/probe/lists.bundle.js
	swiftc -O -o dist/probe/webkit-probe scripts/webkit-probe/probe.swift
	@echo "== column resize highlight (docs/COLUMN_RESIZE_HIGHLIGHT.md)"
	@dist/probe/webkit-probe . scripts/webkit-probe/columns.html 1000 160
	@echo "== drag engine (docs/DRAG_AND_DROP.md, section 10)"
	@dist/probe/webkit-probe . scripts/webkit-probe/drag.html 1000 700
	@echo "== the sidebar and graph wired to it, with the real rules"
	@dist/probe/webkit-probe . scripts/webkit-probe/wiring.html 1000 700
	@echo "== motion (docs/DESIGN.md, Motion)"
	@dist/probe/webkit-probe . scripts/webkit-probe/motion.html 1000 700
	@echo "== the keyboard (docs/DESIGN.md, From the keyboard)"
	@dist/probe/webkit-probe . scripts/webkit-probe/keys.html 1000 700
	@echo "== Repositories and Radar, at the narrowest window and two wider (docs/DESIGN.md)"
	@dist/probe/webkit-probe . scripts/webkit-probe/lists.html 960 600
	@dist/probe/webkit-probe . scripts/webkit-probe/lists.html 1200 760
	@dist/probe/webkit-probe . scripts/webkit-probe/lists.html 1440 900

harness:
	node build.mjs --dev && cd src-tauri && cargo build --features harness,tauri/custom-protocol

icon:
	node scripts/make-icon.mjs && npx tauri icon assets/icon.png -o src-tauri/icons && rm -rf src-tauri/icons/android src-tauri/icons/ios

clean:
	rm -rf dist src-tauri/target
