# Shortcuts for the scripts in scripts/. Run `make` to see them all.

.DEFAULT_GOAL := help
.PHONY: help doctor setup run dev app install dist beta-key owner-key test test-ui test-rust probe harness icon clean

TARGET := universal-apple-darwin
APP := src-tauri/target/$(TARGET)/release/bundle/macos/Burl.app

help:
	@echo "Burl"
	@echo ""
	@echo "  make doctor        check that this Mac can build Burl"
	@echo "  make setup         install the JavaScript tools and the Intel Rust target"
	@echo "  make dev           run Burl from source (debug build)"
	@echo "  make app           build the universal (Apple silicon + Intel) Burl.app"
	@echo "  make install       build it and put it in /Applications (quits and reopens Burl)"
	@echo "  make dist          signed, notarized DMG + update feed entry (Developer ID)"
	@echo "  make beta-key EMAIL=… NAME=…   a licence key for a beta tester"
	@echo "  make test          all the tests (interface and Rust)"
	@echo "  make probe         checks in a hidden WebKit view: column highlights, the drag engine (macOS, swiftc)"
	@echo "  make harness       a debug build the test driver can control (scripts/drive.mjs)"
	@echo "  make icon          redraw the icon and the in-app mark"
	@echo "  make clean         delete build output"

doctor:
	@scripts/doctor.sh

setup:
	npm install
	rustup target add aarch64-apple-darwin x86_64-apple-darwin

dev:
	npx tauri dev

app:
	scripts/build-app.sh

install: app
	scripts/install.sh "$(APP)"

dist:
	scripts/dist.sh

beta-key:
	scripts/beta-key.sh

test: test-ui test-rust

test-ui:
	node --test tests/ui/*.mjs

test-rust:
	cd src-tauri && cargo test

# Needs macOS and swiftc, so it isn't part of `make test`. Nothing appears on screen.
probe:
	@mkdir -p dist/probe
	npx esbuild scripts/webkit-probe/drag.test.js --bundle --format=iife --target=safari15 --log-level=warning --outfile=dist/probe/drag.bundle.js
	npx esbuild scripts/webkit-probe/wiring.test.jsx --bundle --format=iife --target=safari15 --jsx=automatic --define:process.env.NODE_ENV=\"production\" --log-level=warning --outfile=dist/probe/wiring.bundle.js
	swiftc -O -o dist/probe/webkit-probe scripts/webkit-probe/probe.swift
	@echo "== column resize highlight (docs/COLUMN_RESIZE_HIGHLIGHT.md)"
	@dist/probe/webkit-probe . scripts/webkit-probe/columns.html 1000 160
	@echo "== drag engine (docs/DRAG_AND_DROP.md, section 10)"
	@dist/probe/webkit-probe . scripts/webkit-probe/drag.html 1000 700
	@echo "== the sidebar and graph wired to it, with the real rules"
	@dist/probe/webkit-probe . scripts/webkit-probe/wiring.html 1000 700

harness:
	node build.mjs --dev && cd src-tauri && cargo build --features harness,tauri/custom-protocol

icon:
	node scripts/make-icon.mjs && npx tauri icon assets/icon.png -o src-tauri/icons && rm -rf src-tauri/icons/android src-tauri/icons/ios

clean:
	rm -rf dist src-tauri/target
