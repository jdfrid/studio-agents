#!/bin/bash
# Daily X outreach run. Usage: daily.sh [leads-file]
# Default leads file: $X_OUTREACH_HOME/data/leads-<UTC date>.json
set -euo pipefail
HOME_DIR="${X_OUTREACH_HOME:-/root/x-outreach}"
LEADS="${1:-$HOME_DIR/data/leads-$(date -u +%F).json}"
BIN="$(dirname "$(readlink -f "$0")")/x_outreach.py"
[ -f "$LEADS" ] || { echo "no leads file: $LEADS" >&2; exit 1; }
python3 "$BIN" submit --leads "$LEADS" >/dev/null
python3 "$BIN" collect
