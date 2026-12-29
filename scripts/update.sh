#!/usr/bin/env bash
# Downloads every week of the season from ESPN and rewrites js/snapshot.js, the results the page
# falls back on when it cannot reach ESPN. Also rebuilds the single-file copy.
# Usage: scripts/update.sh [season]     Needs curl and Python 3.
set -euo pipefail
cd "$(dirname "$0")/.."
season="${1:-2026}"
feed="$(mktemp -d)"
trap 'rm -rf "$feed"' EXIT
api="https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard?dates=$season"

get() { curl -sf --retry 2 -o "$feed/$1_$2.json" "$api&seasontype=$1&week=$2"; }
pids=()
for week in $(seq 1 18); do get 2 "$week" & pids+=($!); done
for week in 1 2 3 5; do get 3 "$week" & pids+=($!); done
for pid in "${pids[@]}"; do wait "$pid"; done # stop here if any week failed to download

python scripts/build.py "$season" "$feed"
