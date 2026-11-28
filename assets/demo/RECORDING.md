# Record the shark-overdrive demo

The README GIF shows one short story: a design document open in the reader, the side pane with a good grade, two
open questions and two failing tests, then Claude fixes the tests and the grade goes green again.

## Before you record

- Claude Code with the `shark` and `shark-overdrive` plugins (`/plugin install shark-overdrive@shark-skills`).
- `opengrep` and `lizard` in the shark tool folder: run `/shark:doctor` once in any project and install them.
- `asciinema` (3.x) and `agg` (the GIF renderer): `brew install asciinema agg`.
- A terminal of about 200 columns by 50 rows, a dark theme, and a Nerd Font for the side pane icons.

## Make the demo project

```bash
sh assets/demo/setup-overdrive-demo.sh            # prints the folder it made
```

It copies `assets/demo/overdrive/`, adds the starter security rules, turns on the fullscreen TUI and the side pane at
start for that folder only, and commits. Two tests fail on purpose: `splitEvenly` drops the leftover cents.

## Record

```bash
cd "$TMPDIR/shark-overdrive-demo"
asciinema rec --cols 200 --rows 50 --idle-time-limit 2 overdrive.cast -c claude
```

Then, in the session, one prompt at a time. Wait for each answer, and for the side pane to settle, before the next.

| # | Type | What the viewer sees |
| --- | --- | --- |
| 1 | (nothing: wait 3 s) | The side pane: code health A+ with its bars, two questions in Waiting, the session block. |
| 2 | `show me docs/design.md` | The reader opens the document in the main view: the flowchart, the rules table, the zones board, the timeline. Scroll once. |
| 3 | `run the tests` | `node --test`: 2 of 6 fail. The tests row turns red and the grade drops to `C · 2 failing tests`. |
| 4 | `fix splitEvenly so the split tests pass, then run the tests` | Claude edits `src/money.js` and runs the tests: 6 of 6 pass. The tests row turns green and the grade goes back to A+. |
| 5 | Press `ctrl+x tab`, then `1` | The first Waiting question goes to the prompt as "Explain question 1 …". Stop the recording here (`ctrl+d` twice). |

## Make the GIF

```bash
agg --font-size 14 --speed 1.5 --theme monokai overdrive.cast overdrive.gif
cp overdrive.gif <shark-skills>/assets/overdrive.gif
```

Keep the GIF under about 8 MB (GitHub shows larger ones slowly): shorten the waits, or raise `--speed`.
