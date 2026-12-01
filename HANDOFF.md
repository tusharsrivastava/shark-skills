Last edited: 2026-12-01 12:09 IST

# Handoff

## Next

1. `/shark:review` of `main..next` by a fresh reviewer; then its fixes and the Queue, one eval run for all (owner's OK), the merge to `main` and the tag `v0.4.0` (owner's decision).
2. Not seen live yet: the pane at 24 rows, init in a real session with shark-overdrive, the plugin install command.

## Waiting on the user

`node skills/handoff/scripts/decisions.mjs list --open`

## Queue

1. The commit gate ignores a green `verify-staged` run when the staged part is the whole change (`skills/code-health/scripts/health.mjs:1040`): it then asks for one more test run. Fix it with the review's fixes.

## Direction

- One-owner plan: `.shark/local/plans/2026-11-30-one-owner.md` (local). All six rounds are built.
