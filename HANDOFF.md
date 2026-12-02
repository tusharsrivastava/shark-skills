Last edited: 2026-12-03 04:06 IST

# Handoff

## Next, Queue and Backlog

`node skills/handoff/scripts/tasks.mjs list --open` (the task store `.shark/tasks.jsonl`, D-20261202-e9eb; `render` gives Markdown)

## Waiting on the user

`node skills/handoff/scripts/decisions.mjs list --open`

## Left open on purpose

- **Why the pane missed three later turn ends on 2026-12-02** (17:08, 17:23, 17:26): the dropped refresh explains the first miss only. No `$` call that never settles was seen. Since the fix, such a call blocks the block for at most 5.5 min, with a debug-log line. Reopens when the block is older than that with the debug log on.

Accepted limits (D-20261201-af2f, fe96); each opens again when an ordinary session meets it or a counted failure can hide in it.

- **A usage error** (wrong flag) is red until the gate or the same command passes, or until the LLM dismisses it with a reason. Opens again when the hook gets the exit number.
- **A failure seen only with hidden output, or under a turbo, nx or lerna prefix,** has no result that shark reads, so the LLM can dismiss it; the reason is visible (D-20261201-0bda).
- **A filter that hides a runner failure after a whole green summary** (a coverage limit) (D-20261201-adc1).
- **A failed maker before `cd d; git commit`** is silent (1ab4); `mkdir /q/e` without `-p` too. `builtin cd`, `command cd`, `cd nope/../a`, `eval` and `source` are read as they look. Found by attack.
- **`deny-secrets` refuses a Bash command whose text holds a secret pattern**: `.*` in a regex (`grep -E "^#+ .*install"`) reads as the env-file pattern, and so does that pattern written in an argument. The hook tells the LLM, which writes the command again (`[^#]*`, or the Edit tool). Seen in real use 2026-12-03.
- **A test title that is exactly "2 failing"** shows a passing piped mocha run as red. Found by attack.
- **A list line in a code fence** of the handoff file counts as an item. Found by attack.
- **No total time limit for the commit gate** (D-20261201-ed77). Opens again when a limit can end git without leaving `.git/index.lock`.
- **`npm test -- a.js` under a longer row** stays red after a green `npm test`, or is stale: an extra question.
- **A counted failure of an older, unreleased kit** can be dismissed until the next source edit (review of `4cc9ad9`, F3; waits on the owner).

## Direction

- One-owner plan: `.shark/local/plans/2026-11-30-one-owner.md` (local). All six rounds are built.
