# Record the demo GIFs

The README has three GIFs: `assets/overdrive.gif` (See it in action), `assets/music.gif` (Music while you work) and
`assets/demo.gif` (Setup). Each has one script
that records it. The header image `assets/architecture.png` is a still frame, and one script records it too (the last
section). Each script uses `rec-lib.sh`.

## The shark-overdrive GIF

`assets/overdrive.gif` shows one short story: the side pane with a good grade and three decisions waiting, a design
document in the reader, two failing tests that drop the grade to C, Claude's fix, the grade back at A+, a decision in
the prompt, and a click on the ship row.

### Before you record

- Claude Code, and this repository checked out (the demo loads the kit and the mod with `--plugin-dir`).
- `opengrep` and `lizard` in the shark tool folder: run `/shark:doctor` once and install them.
- asciinema 3 and agg, the GIF renderer. With Homebrew: `brew install asciinema agg`. Without it:
  `cargo install --locked asciinema@3.2.0` and `cargo install --locked --git https://github.com/asciinema/agg --tag v1.9.0`.
- tmux, and a Nerd Font for the pane icons (JetBrainsMono Nerd Font Mono renders well).

### Make the demo project

```bash
rsync -a --exclude .git --exclude .config --exclude 'evals/results' ./ /tmp/shark/
sh assets/demo/setup-overdrive-demo.sh /tmp/demo/ledger
```

Use paths outside your home, for the kit and for the project. Claude Code prints the project path in its banner, and
the code-health Stop hook prints the full path of the kit and of the project (`Run: cd "<project>" && node
"<kit>/skills/..."`). A path in your home shows your user name and folder layout in the GIF. The script copies `assets/demo/overdrive/`, adds the starter security rules
and three entries to the decisions store (two questions, one default), turns on the fullscreen TUI for that folder,
and commits two times: the first commit is tagged `v0.1.0`, so the ship row shows "next 0.1.1". Two tests fail on purpose: `splitEvenly` drops the leftover cents. The tests print TAP, so the pass and
fail counts stay in the output even when Claude pipes it through `tail`.

Start Claude Code in the folder once without recording and answer the folder-trust question, so that it does not
show in the recording.

### Record

One script records the whole story:

```bash
bash assets/demo/record-overdrive-demo.sh /tmp/shark /tmp/demo/ledger demo.cast
```

It runs Claude Code in a tmux session that asciinema records (`--headless`, 126 x 44), types each step, and waits
until the screen is still for some seconds before the next step. Then it cleans the cast. What it does, and why:

- **126 x 44.** Under 110 columns the pane moves below the chat; under 126 the ship row is cut. Under about 44 rows
  Code health drops rows. A tmux file turns off the status bar (with the bar the pane gets 43 rows) and keeps your own
  tmux theme out of the GIF (a theme can show your LAN address).
- **No `CLAUDE_*` session variables.** Started from inside a Claude Code session, the demo Claude takes that session's
  variables, runs as its child, and shows that session's title on the prompt border. The launcher removes every
  `CLAUDE_*` variable except `CLAUDE_CONFIG_DIR` and `CLAUDE_BASE_CONFIG`.
- **The ship click** is a mouse click on the state text of the row, sent as an SGR mouse sequence with
  `tmux send-keys -l`.
- **ctrl+c** clears the decision line of step 5 before the click of step 6.
- **The cleaned cast** has no `command` field in the header (it holds local paths) and no last 3 events (tmux exits
  and clears the screen). Its no-break spaces (U+00A0, which Claude Code prints after `❯` and `⎿`) are plain spaces:
  the Nerd Font draws a figure for them. The start-up events have no delay, so the first frame shows the docked board,
  not a black screen.

| # | Step | What the viewer sees |
| --- | --- | --- |
| 1 | `/shark-pane` | The board is docked: the Session block with the ship row, Code health A+, and three questions in the Project block. |
| 2 | `show me docs/design.md` | The reader draws the flowchart, the rules table, the zones board and the timeline. Page down and up two times. |
| 3 | `run the tests` | 2 of 6 fail. The gate row turns red and the grade drops to `C · 2 failing tests`. |
| 4 | `fix splitEvenly so the split tests pass, then run the tests` | Claude edits `src/money.js`; 6 of 6 pass. The grade goes back to A+. |
| 5 | `ctrl+x tab`, then `1` | The first decision goes to the prompt as "Explain decision D-… (…)". |
| 6 | ctrl+c, then a click on the ship row | The prompt asks "Explain the ship status (next 0.1.1 · not ready: not bench tested) …". |

### Make the GIF

```bash
# Monokai colours on a black background
THEME=000000,f8f8f2,000000,f92672,a6e22e,f4bf75,66d9ef,ae81ff,a1efe4,f8f8f2,75715e,f92672,a6e22e,f4bf75,66d9ef,ae81ff,a1efe4,f9f8f5
agg --quiet --font-family "JetBrainsMono Nerd Font Mono" --font-size 14 --speed 1.5 --idle-time-limit 2 \
  --last-frame-duration 5 --theme "$THEME" demo.cast assets/overdrive.gif
```

Before you commit the GIF, search the cast for your user name and home path, and look at the first and the last
frame (`ffmpeg -i assets/overdrive.gif -vf "select=eq(n\,0)" -vsync 0 first.png`). Keep the GIF under about 8 MB.

## The music GIF

`assets/music.gif` shows the music part of the SESSION block: a track plays with its cover, the progress bar and the
time, `z` switches to the compact view, and `z` switches back. No prompt goes to the model.

### Record

```bash
rsync -a --exclude .git --exclude .config --exclude 'evals/results' --exclude 'bench/results' ./ /tmp/shark/
sh assets/demo/setup-overdrive-demo.sh /tmp/demo/music
bash assets/demo/record-music-demo.sh /tmp/shark /tmp/demo/music music.cast
```

Answer the folder-trust question of `/tmp/demo/music` once before you record, as for the shark-overdrive GIF.

- **The demo shares the music daemon and the music settings** of your other sessions that load the kit with
  `--plugin-dir`: the recording plays and pauses in them too, and sets the volume to 15.
- **No settle after the music starts.** The time and the bar change each second, so the screen is never still: the
  script pauses the player first and waits fixed times. The first `settle` after start-up can still wait its full
  60 seconds when a player is already playing; cut that wait out of the cast before you render (set the delay of each
  event before the typed `/shark-pane` to 0).

### Make the GIF

```bash
agg --quiet --font-family "JetBrainsMono Nerd Font Mono" --font-size 14 --speed 1.5 --idle-time-limit 2 \
  --last-frame-duration 4 --theme "$THEME" music.cast assets/music.gif
```

agg draws the cover as quadrant blocks: it does not draw pictures.

## The setup GIF

`assets/demo.gif` shows `/shark:init` on a project without shark, and a new session in which the operator starts by
itself. The kit loads from a copy of the checkout (`--plugin-dir`), not from the marketplace: a marketplace install
gets the published release, not the version that the GIF shows (D-20261204-2337).

```bash
sh assets/demo/setup-init-demo.sh /tmp/demo/ledger-init /tmp/shark
bash assets/demo/record-setup-demo.sh /tmp/shark /tmp/demo/ledger-init setup.cast
```

The setup script copies the ledger demo without `AGENTS.md` and the handoff file, fixes `splitEvenly` (init runs the
gate on the clean tree and leaves out a step that fails), and commits. Its `.claude/settings.local.json` turns on auto
mode and adds the kit folder as a working directory. Without it, Claude Code asks "Allow this read outside the working
directories?" when init reads the kit, and options 1 and 2 of that question change your user settings. Trust the
folder one time before you record, as for the other GIF. If a dialog opens that the script does not answer, the script
stops.

| # | Step | What the viewer sees |
| --- | --- | --- |
| 1 | `claude --plugin-dir /tmp/shark` | Claude Code starts in auto mode. |
| 2 | `/shark:init` | Init scans the project and suggests a value for each section, then asks for "yes". |
| 3 | `yes` | Init writes `AGENTS.md`, the output style, the starter rules and the baseline, and runs the checks. |
| 4 | `/exit`, then `claude --plugin-dir /tmp/shark` | A new session reads `AGENTS.md`. |
| 5 | `add currency codes to formatMoney` | The operator starts by itself: "Path: direct", then a design question with a recommendation. |

The model's answers change from take to take. Record two takes and keep the one whose last answer shows the path line.
Render at speed 2:

```bash
agg --quiet --font-family "JetBrainsMono Nerd Font Mono" --font-size 14 --speed 2 --idle-time-limit 2 \
  --last-frame-duration 6 --theme "$THEME" setup.cast assets/demo.gif
```

## The header image

`assets/architecture.png` is one frame of a session in this repository: the flowchart of `architecture-flow.md`
drawn in the chat, and the side pane with the live state of the repository and the music player.

```bash
bash assets/demo/record-architecture.sh "$PWD" architecture.cast
```

The script starts Claude Code in tmux at 180 x 53, with the kit and the mod as `--plugin-dir`, without the `CLAUDE_*`
variables, with the fullscreen TUI and the pane open at start. At 180 columns the boxes show their full labels; a label
has at most 21 characters. Then it does these steps:

1. It turns music on, pauses it and sets the volume to 15, as the music GIF does. The music notes of that section
   apply here too.
2. It asks: "Print the mermaid block of `assets/demo/architecture-flow.md` as your whole reply: the block only, with
   no other text."
3. When the reply ends, it presses `ctrl+x tab`, `m` (play), then `w` two times (the Project block shows Backlog),
   then `ctrl+x tab` again, so that the prompt has the keys and the pane shows no focus frame.

Render the last frame with agg at `--font-size 24`, then crop the first row (the reply bullet) and the rows from the
"done" line down (for example `ffmpeg -vf crop=2621:1460:0:46`; check the rows on the rendered frame).
