# Record the shark-overdrive demo

`assets/overdrive.gif` shows one short story: the side pane with a good grade and three decisions waiting, a design
document in the reader, two failing tests that drop the grade to C, Claude's fix, and the grade back at A+.

## Before you record

- Claude Code, and this repository checked out (the demo loads the kit and the mod with `--plugin-dir`).
- `opengrep` and `lizard` in the shark tool folder: run `/shark:doctor` once and install them.
- asciinema 3 and agg, the GIF renderer. With Homebrew: `brew install asciinema agg`. Without it:
  `cargo install --locked asciinema@3.2.0` and `cargo install --locked --git https://github.com/asciinema/agg --tag v1.9.0`.
- tmux, and a Nerd Font for the pane icons (JetBrainsMono Nerd Font Mono renders well).

## Make the demo project

```bash
sh assets/demo/setup-overdrive-demo.sh ~/ledger-demo
```

Use a short folder in your home. Claude Code prints the full folder path in its banner, so a deep path shows your
user name and folder layout in the GIF. The script copies `assets/demo/overdrive/`, adds the starter security rules
and three entries to the decisions store (two questions, one default), turns on the fullscreen TUI for that folder,
and commits. Two tests fail on purpose: `splitEvenly` drops the leftover cents. The tests print TAP, so the pass and
fail counts stay in the output even when Claude pipes it through `tail`.

Start Claude Code in the folder once without recording and answer the folder-trust question, so that it does not
show in the recording.

## Record

Record a tmux session, so that a script (or you, from a second terminal) can type into it at a steady pace:

```bash
asciinema rec --headless --window-size 120x44 --idle-time-limit 2 demo.cast \
  -c "tmux -L rec new-session -s rec -x 120 -y 44 'cd ~/ledger-demo && claude --plugin-dir <kit> --plugin-dir <kit>/mods/shark-overdrive --permission-mode acceptEdits --allowedTools \"Bash(npm test:*)\" \"Bash(node:*)\" Read Grep Glob mcp__shark-overdrive__show_document'"
```

120 x 44 is the smallest size that keeps the side pane docked with every row of its blocks: under 110 columns
the pane moves below the chat, and under about 44 rows Code health drops rows. Then type each line with
`tmux -L rec send-keys -t rec`. Wait for each answer and for the pane to settle before the
next line.

| # | Type | What the viewer sees |
| --- | --- | --- |
| 1 | `/shark-pane` | The board docks: Code health A+, three entries in Waiting, the Session block. |
| 2 | `show me docs/design.md` | The reader draws the flowchart, the rules table, the zones board and the timeline. Page up and down once. |
| 3 | `run the tests` | 2 of 6 fail. The tests row turns red and the grade drops to `C · 2 failing tests`. |
| 4 | `fix splitEvenly so the split tests pass, then run the tests` | Claude edits `src/money.js`; 6 of 6 pass. The grade goes back to A+. |
| 5 | `ctrl+x tab`, then `1` | The first decision goes to the prompt as "Explain decision D-… (…)". |

Stop with `tmux -L rec kill-server`.

## Make the GIF

Cut the last events (tmux prints "[server exited]") and the header's `command` field, which holds local paths. Then:

```bash
# Monokai colours on a black background
THEME=000000,f8f8f2,000000,f92672,a6e22e,f4bf75,66d9ef,ae81ff,a1efe4,f8f8f2,75715e,f92672,a6e22e,f4bf75,66d9ef,ae81ff,a1efe4,f9f8f5
agg --font-family "JetBrainsMono Nerd Font Mono" --font-size 14 --speed 1.5 --idle-time-limit 2 \
  --last-frame-duration 5 --theme "$THEME" demo.cast assets/overdrive.gif
```

Before you commit the GIF, search the cast for your user name and home path, and look at the first and the last
frame (`ffmpeg -i assets/overdrive.gif -vf "select=eq(n\,0)" -vsync 0 first.png`). Keep the GIF under about 8 MB.
