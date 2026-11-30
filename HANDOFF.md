Last edited: 2026-11-30 20:16 IST

# Handoff

## Next

1. Look at the pane in a live session: the reason in the header, the list of open issues, and the context bar after `/compact`.
2. Restart a session and check that the operator starts by itself, and that the commit gate asks in an interactive session.

## Waiting on the user

`node skills/handoff/scripts/decisions.mjs list --open`

## Queue

- No security check reads the shell scripts (the installers); ShellCheck would be a new tool, so the owner decides.
- The pane at 24 rows or fewer cuts the legend, the rules and most rows of a block (`board-pane.tsx` layout).
- The time in the pane's gate row is the time of the whole command, not of its test step (`test-results.mjs`).
- The commit gate checks the working folder, not the exact staged part of a split commit (`stale-checks.mjs`).
- A full grade takes about 20 s: the scan has no cache for each file (`health.mjs` `fullFindings`).
- 13 functions are over the complexity budget of 10 (none over 20); the highest are `zone-tree.mjs` `main` and `workspace.mjs` `scan`.

## Direction

- One-owner plan: `.shark/local/plans/2026-11-30-one-owner.md` (local). All six rounds are built.
