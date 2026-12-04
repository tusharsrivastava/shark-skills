# Review calibration

The calibration log records how the owner judged the findings of past reviews. The next review reads it, so that the
reviewer gives each kind of finding at the level that the owner uses. It is the memory of the review.

**File:** `.shark/local/review-calibration.md`, in the repository. In a workspace, a row can also go into the
workspace file `<workspace>/.shark/local/review-calibration.md`, when the owner says that the judgement applies to all
repositories. The main session writes it. The reviewer only reads it.

## Format

```markdown
# Review calibration

| Date | Key | Reviewer label | Owner action | Owner label | Reason | Review |
| --- | --- | --- | --- | --- | --- | --- |
| 2026-11-29 | style/early-return | Optional | downgrade | Nit | "Both forms are fine here." | `reviews/api-412-r1.md` F4 |
| 2026-11-29 | money/rounding | Blocker | agree | Blocker | | `reviews/api-412-r1.md` F1 |
| 2026-11-30 | tests/snapshot-only | Question | upgrade | Blocker | "A snapshot is not a behaviour test for money." | `reviews/web-88-r1.md` Q2 |
```

- **Key:** `<kind>/<topic>`, in the words of the reviewer, the same key for the same kind of finding. Examples:
  `style/naming`, `cx/ccn`, `money/rounding`, `tests/hollow`, `design/layer`, `idempotency/retry`.
- **Owner action:** `agree`, `downgrade`, `upgrade`, `dismiss` (the finding is wrong), or `wontfix` (true, but not
  worth it in this project).
- **Reason:** the words of the owner, short. A row with no reason counts, but cannot be promoted.
- **Review:** the name of the review file and the finding ID. The file itself is removed when the review ends
  (shark:review step 9), so the row keeps what matters: the key, the labels and the reason.

## How the main session records

After the owner reads a review, record one row for each finding that the owner judged: a reply, a key press on the
board, or a comment in the reader. Record also the owner's silence on a Blocker that the owner then let merge, as
`dismiss` with the reason "merged as it was". Do not record a finding that the owner did not see.

## How the reviewer applies it

Read the rows of the repository and of the workspace. The newest row wins for a key. For each finding, look up its
key:

| The log says, for this key | The reviewer does |
| --- | --- |
| 3 or more rows, the same owner label | Gives the finding at that label, and writes `calibrated: <n> of <n>` in its Evidence cell. |
| `dismiss` or `wontfix`, 3 or more times, for a Nit, Optional or FYI | Does not give the finding. Lists the key once in an FYI row: "Not shown, by calibration: <keys>". |
| `dismiss` for a kind that blocks (correctness, security, invariant, tests) | Never hides it. Gives it, and says in one sentence why this case differs from the dismissed ones, or why it is the same failure. Calibration never hides a proved defect. |
| `upgrade` | Looks for the key with more care, and gives it at the owner label. |
| Rows that disagree | Gives the finding at its own label, and names the disagreement in the Evidence cell. |

## Promotion: from calibration to the project file

Calibration is the private memory of one user. The project file is the shared rule. When a key has 3 or more rows with
the same owner action and a reason, the main session proposes one line for `AGENTS.md` (or `CLAUDE.md`): an item of
`## Invariants`, `## Architecture rules`, or the code style chapter of `## Docs layout`. The owner approves the line;
the main session never adds it alone. After the line is in the project file, the reviewer checks the rule from the
project file, and the calibration rows of that key are history.

## Pruning

Rows older than 180 days, and rows of a key that is now a project rule, move to a `## History` section at the end
of the file. The reviewer does not read the history.
