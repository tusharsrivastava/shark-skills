Last edited: 2026-12-02 04:53 IST

# Handoff

## Next

1. **Recordings for 0.4.0** (D-20261201-e05b): `assets/demo.gif` remains; the owner is asked before each recording. Then check the README sentences that describe it (alt text, asciinema caption). Done 2026-12-03: `assets/overdrive.gif` (recorded from `/tmp/demo/ledger` with a copy of the kit in `/tmp/shark` and tmux `status off`, so no home path, no LAN IP and no lost pane row) and the header screenshot `assets/architecture.png`.
2. **PR #10 (`next` → `main`) is open and green**; merge, tag `v0.4.0` and the GitHub release (notes: `.shark/local/notes/release-v0.4.0.md`) wait for the owner.
3. Not seen live yet: the pane's turn-end refresh after the fix (1420d6f), a doubt from a red run in an unknown folder in a real session, `tests dismiss` in a real session, the settings list hover, under 48 columns, `show_document` against the real engine, init with shark-overdrive, the plugin install command, Linux.

## Waiting on the user

`node skills/handoff/scripts/decisions.mjs list --open`

## Queue

None. Two defects closed on 2026-12-02: a red run in an unknown folder (D-20261201-f6e4, D-20261202-0ba2), and the pane CODE HEALTH that kept an old answer (a refresh during a running review was dropped; now one follow-up run, and a review that never ends blocks for at most the review timeout plus 30 s).

## Backlog

1. **Ship status in the SESSION block** (D-20261201-4b30): `shipped <version>`, `shippable <next version>`, `do not ship` with the first reason, in place of the `next` row. The kit computes it from a closed table. First item after the 0.4.0 merge.
2. **Long hostile text**: `! ! !` and `{ { {` still take quadratic time in the step reader.
3. **Fuzz the step reader** (fast-check, test-only dev dependency): a property test on `stepsOf` in `skills/code-health/scripts/shell.mjs` with generated commands. Rules: it never throws, its time grows at most linearly with the length, and no step gets a folder other than the one bash gives (an unsure step stays unknown). It makes item 2 a failing test first.
4. **Timed tests fail under load**: the two "100000 characters in under 1 s" tests in `skills/code-health/scripts/shell.test.mjs:294` take about 600 ms alone (60 % of the limit) and 2.6 to 2.9 s while other tests run; `mods/shark-overdrive/tests/grade-follow.test.tsx` hit its 5 s limit once under load. Test the time ratio between 10,000 and 100,000 characters in place of a fixed limit, and give the grade-follow test a mocked clock or more room.
5. **Coverage % in the code-health rows** (owner, 2026-12-02): an optional `test:coverage` row whose command writes LCOV, Cobertura XML or a Go cover profile; the kit reads the line % from the file, never from text. The tests row shows the whole % and the diff coverage (changed lines that a test runs). Shown, not scored at first (a score invites tests that cover lines and check nothing; test bite measures that better). Open: whether `claude plugin test` can give a coverage report for the mod.

## Left open on purpose

- **Why the pane missed three later turn ends on 2026-12-02** (17:08, 17:23, 17:26): the dropped refresh explains the first miss only. No `$` call that never settles was seen. Since the fix, such a call blocks the block for at most 5.5 min, with a debug-log line. Reopens when the block is older than that with the debug log on.

Accepted limits (D-20261201-af2f, fe96); each opens again when an ordinary session meets it or a counted failure can hide in it.

- **A usage error** (wrong flag) is red until the gate or the same command passes, or until the LLM dismisses it with a reason. Opens again when the hook gets the exit number.
- **A failure seen only with hidden output, or under a turbo, nx or lerna prefix,** has no result that shark reads, so the LLM can dismiss it; the reason is visible (D-20261201-0bda).
- **A filter that hides a runner failure after a whole green summary** (a coverage limit) (D-20261201-adc1).
- **A failed maker before `cd d; git commit`** is silent (1ab4); `mkdir /q/e` without `-p` too. `builtin cd`, `command cd`, `cd nope/../a`, `eval` and `source` are read as they look. Found by attack.
- **A test title that is exactly "2 failing"** shows a passing piped mocha run as red. Found by attack.
- **A list line in a code fence** of the handoff file counts as an item. Found by attack.
- **No total time limit for the commit gate** (D-20261201-ed77). Opens again when a limit can end git without leaving `.git/index.lock`.
- **`npm test -- a.js` under a longer row** stays red after a green `npm test`, or is stale: an extra question.
- **A counted failure of an older, unreleased kit** can be dismissed until the next source edit (review of `4cc9ad9`, F3; waits on the owner).

## Direction

- One-owner plan: `.shark/local/plans/2026-11-30-one-owner.md` (local). All six rounds are built.
