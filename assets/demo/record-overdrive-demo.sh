#!/bin/bash
# Records the shark-overdrive demo (RECORDING.md): starts Claude Code in a tmux session that asciinema records, types
# the 6 steps, and writes a cleaned cast for agg.
#
#   bash assets/demo/record-overdrive-demo.sh <kit copy> <demo project> <out.cast>
#   bash assets/demo/record-overdrive-demo.sh /tmp/shark /tmp/demo/ledger demo.cast
set -euo pipefail
kit=${1:?kit copy}
project=${2:?demo project}
out=${3:?output cast}
# shellcheck source=assets/demo/rec-lib.sh
. "$(dirname "$0")/rec-lib.sh"

click_ship() {
  local s row line pre col
  s=$(screen)
  row=$(echo "$s" | grep -n "ship     next" | cut -d: -f1)
  line=$(echo "$s" | sed -n "${row}p")
  pre=${line%%next 0.*}
  col=$(($(printf '%s' "$pre" | wc -m) + 20))
  t -l $'\e[<0;'"$col"';'"$row"'M'
  sleep 0.15
  t -l $'\e[<0;'"$col"';'"$row"'m'
}

run=$(launcher "$project" "exec claude --plugin-dir \"$kit\" --plugin-dir \"$kit/mods/shark-overdrive\" --permission-mode acceptEdits \
  --allowedTools \"Bash(npm test:*)\" \"Bash(node:*)\" Read Grep Glob mcp__shark-overdrive__show_document")
record "$out.raw" 126 44 "$run"
wait_for "CODE HEALTH  A" 120
settle 4 60
log "1 /shark-pane"
typed "/shark-pane"
settle 4
log "2 reader"
typed "show me docs/design.md"
settle 6 240
for key in NPage NPage PPage PPage; do
  sleep 2.5
  t "$key"
done
settle 3
t Escape
settle 3
log "3 tests"
typed "run the tests"
settle 8 300
log "4 fix"
typed "fix splitEvenly so the split tests pass, then run the tests"
settle 8 400
log "5 decision"
t C-x Tab
sleep 1.5
t 1
settle 4
sleep 2
t C-c
settle 3
log "6 ship row"
sleep 1
click_ship
settle 4
sleep 4
stop
rm -f "$run"
clean_cast "$out.raw" "$out" "Backlog"
log "cast: $out"
