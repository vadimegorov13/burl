#!/bin/bash
# Issues a Burl licence key for a beta tester (or anyone you give one to), with the
# one-click activation link, and notes it in ~/.config/mac-utilities/issued-keys.csv
# (who has which key, for support). Same keys and tool as VisorPro: suite-kit's suite-licence.
#
#   make beta-key EMAIL=tester@example.com NAME="Tester Name"
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SUITE_KIT="${SUITE_KIT:-$ROOT/../suite-kit}"
[[ -d "$SUITE_KIT" ]] || SUITE_KIT="$ROOT/../../suite-kit" # burl/burl-app layout
EMAIL="${EMAIL:?usage: make beta-key EMAIL=… [NAME=…] [ID=…]}"
ID="${ID:-beta-$(date +%Y%m%d)-$(uuidgen | cut -c1-8 | tr 'A-Z' 'a-z')}"
ARGS=(issue burl "$EMAIL" --id "$ID")
[[ -n "${NAME:-}" ]] && ARGS+=(--name "$NAME")
OUTPUT=$(arch -arm64 swift run --package-path "$SUITE_KIT" -c release suite-licence "${ARGS[@]}" 2>/dev/null)
KEY=$(echo "$OUTPUT" | grep '^MUS1-')
LINK=$(echo "$OUTPUT" | grep '^burl://')
LOG="$HOME/.config/mac-utilities/issued-keys.csv"
[[ -f "$LOG" ]] || echo "date,id,email,name" > "$LOG"
echo "$(date +%Y-%m-%d),$ID,$EMAIL,\"${NAME:-}\"" >> "$LOG"
cat <<MSG
Burl key for ${NAME:-$EMAIL} ($ID):

$KEY

One-click activation link (Burl must be installed):
$LINK

Logged in $LOG
MSG
