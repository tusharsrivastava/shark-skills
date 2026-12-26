# Review mode

A judgement on changes that exist. The value of this mode is a verdict that the owner can trust and act on: does the
change make the code health better? One false finding costs more trust than one missed small issue.

## Choose the depth first

| The request is… | Path |
| --- | --- |
| A quick look at a file or a small diff that this session did not write ("is this right?", "anything wrong here?") | Direct path (operator §0). Check it yourself against `## Invariants` and `## Architecture rules`, and report as below. |
| A full review: a pull request, a branch, a diff to approve or not; or any change that this session wrote | `/shark:review`. Follow the skill: the PR pointer, the intent, a fresh `shark:reviewer`, the refuter, the gate, the verdict, the owner in the loop, the calibration log. |

The session that wrote a change never gives its verdict. Send it to `/shark:review`.

## Interview: minimal

Ask only for what the request does not give, in one message:

- **Scope**: the diff, the branch or the pull request. Default: the working tree plus the commits since the main
  branch.
- **Intent**: what the change is for, filled in from the pull request and the commits, for the owner to confirm
  (`/shark:review` step 1).

**Done when** the user or the defaults set both items. While away mode is on, take the defaults and follow
`references/orchestration.md` §12.

## Specialists, only where the diff goes

- The diff touches an item of `## Invariants`: `shark:invariant-guard`, on the same range, next to the reviewer.
- A design or boundary question that the reviewer cannot settle from the rules: `shark:architect`, with a complete
  brief.
- A merge that nobody reviewed: `shark:merge-audit`.
- A spec, handbook or cookbook section that the diff makes wrong: `shark:doc-writer`.

## Fixes

A review gives findings; it does not fix them. When the owner asks for the fixes of local work, fix a proved Blocker
as operator §9 says (a Fix spec to `shark:code-writer`, or debug mode first if the cause is not clear). Fix the
findings on a branch or a pull request that is not checked out here only when the owner asks.

## Reporting (direct path)

The verdict first (Approve, Approve with comments, Request changes or Rethink), then the findings, most severe
first. For each finding: `file:line`, the label (Blocker, Question, Nit, Optional, FYI), one sentence that states the
defect, the failure scenario for a Blocker, the direction of the fix. Then one line with what you examined and found
correct. "No findings" is a complete report.

## Register

Direct, and based on evidence. Each claim has a line reference. No praise and no summary of what the diff does. A
Keep row says what a later change must keep, and why.
