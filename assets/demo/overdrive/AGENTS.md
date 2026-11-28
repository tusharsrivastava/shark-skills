# AGENTS.md: ledger-demo

A small ledger library, used to record the shark-overdrive demo.

## Commands

| Key | Command | Limit or note |
| --- | --- | --- |
| `gate:fast` | `node --test` | The unit tests. |
| `test <paths>` | `node --test <paths>` | |
| `analyze:file` | `opengrep scan --quiet --disable-version-check -f .shark/rules --sarif-output={out} {file}` and `lizard --csv {file}` | |
| `analyze:full` | `opengrep scan --quiet --disable-version-check -f .shark/rules --sarif-output={out} .` and `lizard --csv .` | |

## Invariants

| # | Invariant | Check |
| --- | --- | --- |
| 1 | Money is integer cents. A split or a discount never loses or makes up a cent. | `test/money.test.js` |

## Secrets

- Never read or write: `.env`, `.env.*`. The only exception: `.env.example`.

## Docs layout

| Item | Path |
| --- | --- |
| Specification | `docs/design.md` |
| Handoff file (state between sessions) | `HANDOFF.md` |
