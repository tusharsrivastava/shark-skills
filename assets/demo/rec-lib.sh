#!/bin/bash
# Helpers of the demo recordings (RECORDING.md), sourced by record-*-demo.sh. They drive the tmux session "rec".

t() { tmux -L rec send-keys -t rec "$@"; }
screen() { tmux -L rec capture-pane -p -t rec; }
log() { echo "$(date +%T) $*"; }

# Waits until the screen is still for <quiet> seconds and Claude is not working; at most <max> seconds.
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

# Stops the recording when Claude Code shows a dialog that the script does not answer.
no_dialog() {
  if screen | grep -qE "Esc to cancel|Enter to confirm"; then
    log "a dialog is open: stop"
    screen | tail -20
    tmux -L rec kill-server
    exit 1
  fi
}

# Types a line at a steady pace and sends it.
typed() {
  t -l "$1"
  sleep 1.2
  t Enter
}

# Waits until the screen shows <text>; at most <max> seconds.
wait_for() {
  local text=$1 max=${2:-60} i
  for ((i = 0; i < max; i++)); do
    screen 2> /dev/null | grep -qF -- "$text" && return 0
    sleep 1
  done
  log "wait_for: no \"$text\""
}

# Writes a launcher that runs <command> in <folder> without the CLAUDE_* variables of the calling session, which
# make the demo Claude run as its child and show that session's title. Prints the launcher path.
launcher() {
  local folder=$1 command=$2 file
  file=$(mktemp)
  cat > "$file" <<EOF
#!/bin/bash
for v in \$(compgen -e | grep -E '^CLAUDE_' | grep -vE '^CLAUDE_(CONFIG_DIR|BASE_CONFIG)\$'); do unset "\$v"; done
cd "$folder" || exit 1
$command
EOF
  chmod +x "$file"
  echo "$file"
}

# Starts asciinema on a new tmux session "rec" that runs <launcher>. Sets $recorder and $tmux_conf.
record() {
  local raw=$1 cols=$2 rows=$3 run=$4
  tmux_conf=$(mktemp)
  echo "set -g status off" > "$tmux_conf"
  tmux -L rec kill-server 2> /dev/null || true
  asciinema rec --headless --overwrite --window-size "${cols}x${rows}" --idle-time-limit 2 "$raw" \
    -c "tmux -L rec -f $tmux_conf new-session -s rec -x $cols -y $rows $run" > /dev/null 2>&1 &
  recorder=$!
}

# Ends the recording.
stop() {
  tmux -L rec kill-server
  wait "$recorder" || true
  rm -f "$tmux_conf"
}

# Cleans a raw cast into <out>: no header command (local paths), no last 3 events (tmux exits and clears the
# screen), plain spaces for U+00A0 (the Nerd Font draws a figure for it), and no delay before the screen shows
# <ready>, so that the first frame is not a black screen.
clean_cast() {
  node - "$1" "$2" "$3" <<'EOF'
const [raw, out, marker] = process.argv.slice(2);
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
  if (ready < 0 && seen.includes(marker)) ready = i;
});
for (const e of events.slice(0, ready + 3)) e[0] = 0;
fs.writeFileSync(out, [JSON.stringify(header), ...events.map((e) => JSON.stringify(e))].join("\n") + "\n");
EOF
  rm -f "$1"
}
