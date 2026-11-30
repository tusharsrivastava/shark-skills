Last edited: 2026-11-30 17:35 IST

# Handoff

## Next

1. Round 5: one operator marker for each session.
2. Round 6: agreement tests, the duplication measure (D-20261130-f0c4), CI.
3. Full eval run and a new attestation (about $4), after round 6 and before the push. Wait for the owner's OK.

## Waiting on the user

`node skills/handoff/scripts/decisions.mjs list --open`

## Queue

- `last-health.sarif` holds only the last file after per-file checks (`cmdFile`), not the full list.
- One operator marker for each git folder: a second session overwrites it, and the pane never goes back to off.
- CI runs neither the pane tests nor `arch:check` (`.github/workflows/checks.yml`).
- The commit gate takes any one passing test command as tested; it must ask for the project's gate row when there is one.
- `arch:check` covers `skills` and `hooks` only; nothing checks `mods`.
- README "the main session never writes code" is not true for the direct path of the operator.
- TypeScript-only security rules count as JavaScript rules (`SECURITY_LANG` in `languages.mjs`). Not reproduced.

## Direction

- One-owner plan: `.shark/local/plans/2026-11-30-one-owner.md` (local). Rounds 1 to 4 are done.
