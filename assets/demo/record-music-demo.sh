#!/bin/bash
# Records the music player of shark-overdrive (RECORDING.md): starts Claude Code in a tmux session that asciinema
# records, turns music on, plays, toggles the compact view and back, and writes a cleaned cast for agg.
#
#   bash assets/demo/record-music-demo.sh <kit copy> <demo project> <out.cast>
#   bash assets/demo/record-music-demo.sh /tmp/shark /tmp/demo/music demo-music.cast
#
# No prompt goes to the model: the steps are slash commands and pane keys. The demo shares the music daemon and the
# music settings of other sessions that load the kit with --plugin-dir: it plays in them too. After play starts, the
# screen changes each second (the time and the bar), so the script pauses the player first
# and waits fixed times after music is on, never settle.
set -euo pipefail
kit=${1:?kit copy}
project=${2:?demo project}
out=${3:?output cast}
# shellcheck source=assets/demo/rec-lib.sh
. "$(dirname "$0")/rec-lib.sh"

pane_key() {
  t -l "$1"
  sleep "${2:-6}"
}

run=$(launcher "$project" "exec claude --plugin-dir \"$kit\" --plugin-dir \"$kit/mods/shark-overdrive\" --permission-mode acceptEdits")
record "$out.raw" 126 44 "$run"
wait_for "CODE HEALTH" 120
settle 4 60
no_dialog
log "1 board"
typed "/shark-pane"
sleep 4
log "2 music on, paused, volume 15"
typed "/shark-settings music on"
sleep 6
typed "/shark-music pause"
sleep 3
typed "/shark-music volume 15"
sleep 3
log "3 play"
t C-x Tab
sleep 1.5
pane_key m 4
wait_for "Music by Purrple Cat" 60
sleep 8
log "4 compact view"
pane_key z 8
log "5 full view"
pane_key z 8
t Escape
sleep 3
stop
rm -f "$run"
clean_cast "$out.raw" "$out" "CODE HEALTH"
log "cast: $out"
