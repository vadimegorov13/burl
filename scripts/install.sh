#!/bin/bash
# Puts a built Burl.app in /Applications: quits a running Burl first, reopens it after.
set -euo pipefail
SRC="${1:?usage: install.sh path/to/Burl.app}"
DEST="/Applications/Burl.app"
RUNNING=0
if pgrep -x burl >/dev/null || pgrep -f "/Applications/Burl.app/Contents/MacOS/" >/dev/null; then
  RUNNING=1
  # Ask nicely; if macOS holds the request (an automation prompt nobody can answer), send a quit signal.
  ( osascript -e 'tell application id "com.macutilities.Burl" to quit' >/dev/null 2>&1 & ); 
  for _ in $(seq 1 60); do pgrep -f "/Applications/Burl.app/Contents/MacOS/" >/dev/null || break; sleep 0.1; done
  pkill -TERM -f "/Applications/Burl.app/Contents/MacOS/burl" 2>/dev/null || true
  for _ in $(seq 1 30); do pgrep -f "/Applications/Burl.app/Contents/MacOS/" >/dev/null || break; sleep 0.1; done
fi
rm -rf "$DEST"
ditto "$SRC" "$DEST"
echo "Installed $DEST"
[[ $RUNNING == 1 || "${OPEN:-1}" == 1 ]] && open "$DEST"
