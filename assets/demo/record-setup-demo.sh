#!/bin/bash
# Records the setup demo (RECORDING.md): /shark:init on a project without shark, then a new session in which the
# operator starts by itself. Writes a cleaned cast for agg.
#
#   bash assets/demo/record-setup-demo.sh <kit copy> <demo project> <out.cast>
#   bash assets/demo/record-setup-demo.sh /tmp/shark /tmp/demo/ledger-init setup.cast
set -euo pipefail
kit=${1:?kit copy}
project=${2:?demo project}
out=${3:?output cast}
# shellcheck source=assets/demo/rec-lib.sh
. "$(dirname "$0")/rec-lib.sh"

prompt='ledger $ '
prompt_shown='ledger $'
start_claude="claude --plugin-dir $kit"
run=$(launcher "$project" "export PS1='$prompt'; exec bash --noprofile --norc -i")
record "$out.raw" 120 40 "$run"
wait_for "$prompt_shown" 30
sleep 2
log "1 claude"
typed "$start_claude"
wait_for "Claude Code" 60
settle 4 60
log "2 /shark:init"
typed "/shark:init"
settle 8 400
no_dialog
log "3 yes"
typed "yes"
settle 8 600
no_dialog
log "4 new session"
typed "/exit"
wait_for "--resume" 30
sleep 2
typed "$start_claude"
settle 4 60
log "5 first request"
typed "add currency codes to formatMoney"
settle 6 300
sleep 4
stop
rm -f "$run"
clean_cast "$out.raw" "$out" "$prompt_shown"
log "cast: $out"
