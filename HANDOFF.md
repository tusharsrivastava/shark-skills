Last edited: 2026-12-01 22:07 IST

# Handoff

## Next

1. Build the defects and Backlog split, the PROJECT tabs and the six Queue fixes to the architect's design (D-20261201-575d, 0d51, 857e).
2. Before the push: review the README and the demo recordings with the owner (wrong today: `README.md` operator start, `docs/architecture.md` lines on coverage and the marker; a plugin icon is missing; screenshot model: `.shark/local/readme/`). Then one eval run (owner's OK), the push, the merge to `main` and the tag `v0.4.0` (owner's decision).
3. Not seen live yet: the new pane states, the pane at 24 rows and under 48 columns, `show_document` against the real engine, init in a real session with shark-overdrive, the plugin install command, Linux.

## Waiting on the user

`node skills/handoff/scripts/decisions.mjs list --open`

## Queue

All work on `next` is one version, 0.4.0, made by the merge into `main` (the owner's rule of 2026-12-01). Known defects after review round 3; all are fixed on `next` before the merge (D-20261201-857e):

1. The commit gate gives no answer after `cd <dir>` with a carriage return at its end, and after a `cd` to a folder that does not exist (`stale-checks.mjs`).
2. A narrower green `verify-staged` run hides a red one on the same staged part (D-20261201-9e30).
3. Two gate rows with the same start: a red end-to-end run that stopped in its setup is cleared by the fast row (X4, D-20261201-90f0); cargo and mocha failures count as failures with no test result.
4. A usage error on a row with arguments stays red until a source edit (D-20261201-3e80).
5. One total time limit for the whole gate decision, and very long hostile text (100,000 characters) takes quadratic time in the step reader.
6. A suffixed script name with no summary is green in a project with no gate row (D-20261201-e2a7).

## Direction

- One-owner plan: `.shark/local/plans/2026-11-30-one-owner.md` (local). All six rounds are built.
