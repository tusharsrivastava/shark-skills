#!/bin/bash
# Records the header image of the README (RECORDING.md): the flowchart of architecture-flow.md drawn in the chat, and
# the side pane with the live state of the repository and the music player. Writes a cleaned cast for agg.
#
#   bash assets/demo/record-architecture.sh <kit> <out.cast>
#   bash assets/demo/record-architecture.sh "$PWD" architecture.cast
#
# The session runs in <kit>, so the pane shows the state of that repository. The demo shares the music daemon and the
# music settings of other sessions that load the kit with --plugin-dir: it plays in them too, at volume 15.
set -euo pipefail
kit=${1:?kit checkout}
out=${2:?output cast}
# shellcheck source=assets/demo/rec-lib.sh
. "$(dirname "$0")/rec-lib.sh"

settings='{"tui":"fullscreen","pluginConfigs":{"shark-overdrive@inline":{"options":{"panesOnStartup":true}}}}'
run=$(launcher "$kit" "exec claude --plugin-dir \"$kit\" --plugin-dir \"$kit/mods/shark-overdrive\" --settings '$settings'")
record "$out.raw" 180 53 "$run"
wait_for "CODE HEALTH" 120
settle 4 60
no_dialog
log "1 music on, paused, volume 15"
typed "/shark-settings music on"
sleep 6
typed "/shark-music pause"
sleep 3
typed "/shark-music volume 15"
sleep 3
log "2 the flowchart"
typed 'Print the mermaid block of `assets/demo/architecture-flow.md` as your whole reply: the block only, with no other text.'
sleep 5
settle 6 300
no_dialog
log "3 play, Backlog tab"
t C-x Tab
sleep 1.5
t -l m
wait_for "Music by" 60
sleep 2
t -l w
sleep 1.5
t -l w
sleep 1.5
t C-x Tab
sleep 8
stop
rm -f "$run"
clean_cast "$out.raw" "$out" "CODE HEALTH"
log "cast: $out"
