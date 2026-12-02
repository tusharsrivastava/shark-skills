# AGENTS.md: ledger-demo

A small ledger library, used to record the shark-overdrive demo.

## Commands

| Key | Command | Limit or note |
| --- | --- | --- |
| `gate:fast` | `npm test` | The unit tests (TAP output: the pass and fail counts come last). |
| `test <paths>` | `node --test --test-reporter=tap <paths>` | |
| `analyze:file` | `opengrep scan --quiet --disable-version-check -f .shark/rules --sarif-output={out} {file}` and `lizard --csv {file}` | |
| `analyze:full` | `opengrep scan --quiet --disable-version-check -f .shark/rules --sarif-output={out} .` and `lizard --csv .` | |
| `arch:check` | `node scripts/arch-check.js` | Code in `src/` never imports `test/` (SARIF on stdout). |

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

## Session harness

shark-operator-start: on

Invoke `/shark:operator` first, before the first answer.
