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
cols=126
rows=44
raw="$out.raw"
conf=$(mktemp)
launcher=$(mktemp)
echo "set -g status off" > "$conf"
cat > "$launcher" <<EOF
#!/bin/bash
for v in \$(compgen -e | grep -E '^CLAUDE_' | grep -vE '^CLAUDE_(CONFIG_DIR|BASE_CONFIG)\$'); do unset "\$v"; done
cd "$project" || exit 1
exec claude --plugin-dir "$kit" --plugin-dir "$kit/mods/shark-overdrive" --permission-mode acceptEdits \
  --allowedTools "Bash(npm test:*)" "Bash(node:*)" Read Grep Glob mcp__shark-overdrive__show_document
EOF
chmod +x "$launcher"

t() { tmux -L rec send-keys -t rec "$@"; }
screen() { tmux -L rec capture-pane -p -t rec; }
log() { echo "$(date +%T) $*"; }
settle() {
  local quiet=${1:-6} max=${2:-300} last="" same=0 i now
  for ((i = 0; i < max; i++)); do
    sleep 1
    now=$(screen | cksum)
    if [ "$now" = "$last" ] && ! screen | grep -q "esc to interrupt"; then same=$((same + 1)); else same=0; fi
    last=$now
    [ "$same" -ge "$quiet" ] && return 0
  done
  log "settle: timeout"
}
typed() {
  t -l "$1"
  sleep 1.2
  t Enter
}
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

tmux -L rec kill-server 2>/dev/null || true
asciinema rec --headless --overwrite --window-size "${cols}x${rows}" --idle-time-limit 2 "$raw" \
  -c "tmux -L rec -f $conf new-session -s rec -x $cols -y $rows $launcher" > /dev/null 2>&1 &
recorder=$!
until screen 2> /dev/null | grep -q "CODE HEALTH  A"; do sleep 1; done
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
tmux -L rec kill-server
wait "$recorder" || true
rm -f "$conf" "$launcher"

node - "$raw" "$out" <<'EOF'
const [raw, out] = process.argv.slice(2);
const fs = require("node:fs");
const lines = fs.readFileSync(raw, "utf8").trim().split("\n");
const header = JSON.parse(lines[0]);
delete header.command;
const events = lines.slice(1, -3).map((l) => JSON.parse(l));
let seen = "";
let ready = -1;
events.forEach((e, i) => {
  if (e[1] !== "o") return;
  e[2] = e[2].replaceAll(" ", " ");
  seen += e[2];
  if (ready < 0 && seen.includes("Backlog")) ready = i;
});
for (const e of events.slice(0, ready + 3)) e[0] = 0;
fs.writeFileSync(out, [JSON.stringify(header), ...events.map((e) => JSON.stringify(e))].join("\n") + "\n");
EOF
rm -f "$raw"
log "cast: $out"
