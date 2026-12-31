---
name: status
description: Shows where the work stands in this repository - the test state and why it is stale or red, the code-health review, the grade, the ship status, and the command rows that shark runs. Reads only. Use when the user says status, where do things stand, why are the tests stale, or which commands shark runs.
---

# Status

Show the state of the repository from the kit's own records. This skill reads only: it runs no gate, no review, no
analyzer and no test, and it writes no file. `H` is
`"${CLAUDE_PLUGIN_ROOT:-<directory of this skill>/../..}/skills/code-health/scripts/health.mjs"`.

## Steps

1. Run `node H state --json`. It gives `state.tests`, `state.review` and `state.grade` in one call.
2. When the tests are not `green`, run `node H tests why`. It names the red runs, or each file that changed since the
   last test run.
3. Run `node H ship --json` for the ship state and its factors.
4. When the user asks which commands shark runs, or gives the argument `commands`, run `node H project --json` and
   show the rows of `info.commands`.

With the argument `why`, do steps 1 and 2 only.

## Report

One table, then one recommendation:

| Item | State | Detail | Next step |
| --- | --- | --- | --- |
| Tests | the word that `state` gave | the reason from `tests why`, the changed files in a short list | run the gate row (`H gate <key>`) |
| Review | | the stale files or the open findings | `/shark:code-health` |
| Grade | | the grade and the dimension that limits it | |
| Ship | | the first factor | |

Copy each state word exactly as the command printed it. When a command fails or the project has no rows, write
"not verified" in that row, with the reason. Recommend the one next step that unblocks the most: red tests first,
then stale tests, then the review.
