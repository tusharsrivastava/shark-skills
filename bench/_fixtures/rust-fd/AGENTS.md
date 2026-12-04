# AGENTS.md: fd

## Commands

| Key | Command | Limit or note |
| --- | --- | --- |
| `setup` | `none` | Rust toolchain only (MSRV 1.90.0); `cargo` fetches dependencies. |
| `gate:fast` | `cargo fmt -- --check && cargo clippy --locked --all-targets --all-features -- -Dwarnings && cargo test --locked --all-features` | Same checks as CI (fmt, clippy, tests). |
| `gate:scoped <paths>` | `cargo fmt -- --check && cargo clippy --locked --all-targets --all-features -- -Dwarnings && cargo test --locked --all-features <paths>` | `<paths>` is a test name filter or `--test <file>`. |
| `gate:full` | `cargo fmt -- --check && cargo clippy --locked --all-targets --all-features -- -Dwarnings && cargo test --locked --all-features && make completions` | CI also builds for other targets; those run in CI only. |
| `test <paths>` | `cargo test --locked <paths>` | Runs only the given tests. |
| `lint` | `cargo clippy --locked --all-targets --all-features -- -Dwarnings` | |
| `format` | `cargo fmt` | |
| `typecheck` | `cargo check --locked --all-targets --all-features` | Checks the source and the tests. |
| `run` | `cargo run --locked --` | Runs the `fd` binary. |
| `test-db:copy` | `none` | No database. |
| `bench` | `none` | |
| `analyze:file` | `opengrep scan --quiet --disable-version-check -f .shark/rules --sarif-output={out} {file}` and `lizard --csv {file}` | Under 2 s on one file. |
| `analyze:diff` | `none` | |
| `arch:check` | `none` | |
| `analyze:full` | `opengrep scan --quiet --disable-version-check -f .shark/rules --sarif-output={out} .` and `lizard -Eduplicate --csv .` | The whole repository. |

## Invariants

| # | Invariant | Check |
| --- | --- | --- |
| 1 | Each public command-line flag, its output format and its exit codes (`src/exit_codes.rs`) stay the same unless the owner approves a change. | `tests/` integration tests; review question: does the diff change a flag, an output line or an exit code? |
| 2 | Code never panics on user input (paths that are not UTF-8, broken symlinks, unreadable folders). | `cargo clippy` with `-Dwarnings`; review question: does the diff add `unwrap` or `expect` on input data? |

## Architecture rules

- Layers: `main.rs` > `walk.rs`, `exec`, `output.rs` > `filter`, `fmt`, `filesystem.rs`, `patterns.rs` > `config.rs`, `cli.rs`, `error.rs`. An inner module never imports an outer one.
- Module boundary: other modules import a folder module (`exec`, `filter`, `fmt`) only through its `mod.rs`.
- Enforced by: review only (no architecture tool in the project).
- Production code paths (`shark:code-writer` only): `src/`, `tests/`.

## Test scope

- **Scoped gate (the default)** for each change, fix and commit: `gate:scoped <paths>`. The paths are the test
  folder of each changed module, each changed test file, and the tests of each caller of a changed facade.
- **Full gate**, one time, only when:
  - the change touches shared code: `src/cli.rs`, `src/config.rs`, `src/walk.rs`, `tests/testenv/`;
  - the change edits `Cargo.toml`, `Cargo.lock` or the dependencies;
  - a branch merges into the main branch;
  - the user asks for it.
- Each report names the gate that ran and its paths.

## Secrets

- Never read or write: `.env, .env.*, secrets/*, *.pem, *.key`. The only exception: `.env.example`.
- Enforced by: the shark hook `deny-secrets`. It reads the two lists above and refuses each tool call on these files
  (Read, Edit, Write, Grep, and Bash commands that name them). Example files (`*.example`, `*.sample`, `*.template`)
  always stay readable. Write `none` in the first list to turn the hook off.
- The application loads no secrets. The release workflow uses GitHub Actions secrets.
- A report or a document names a setting, never its value.

## Docs layout

| Item | Path |
| --- | --- |
| Specification | `none` (the manual page `doc/fd.1` and `README.md` describe the behaviour) |
| Handbook (how the code works) | `none` |
| Cookbook (tutorials) | `none` |
| Decisions log | `.shark/decisions.jsonl` |
| Handoff file (state between sessions) | `HANDOFF.md` |

> When code and the documentation disagree, the tests win. Record each resolved gap in the decisions log.

## Owner rules

| Item | Rule |
| --- | --- |
| Push | Push only when the owner asks. |
| Long checks | A check that can run longer than 10 min starts only after the owner's OK, each time. |
| Deploy | Releases follow `doc/release-checklist.md`; the owner releases. |
| Approvals | New permissions, new runtime dependencies, business-rule changes, and changes to a flag or an output format. |

## Session harness

Invoke `/shark:operator` first, before the first answer.

shark-operator-start: on

<!-- shark:working-rules:begin (managed by /shark:init; make a rule stricter here, never weaker) -->
## Working rules

These rules come from the build of a production system. Each one prevents a failure that cost hours. The full
methods are in the `shark:operator` references; agents get them in their briefs.

### 1. How a session runs

- **The session harness runs first**, before the first answer. `## Session harness` names it; the default is
  `/shark:operator`.
- **Small code changes stay in the main session:** a question, a quick look at a small diff, or a change with a
  clear expected result in 3 modules or fewer and about 10 files or fewer, with no migration and no unapproved
  public-interface change. The main session checks its own diff against `## Invariants`.
- **A full review goes to a fresh `shark:reviewer`** (`/shark:review`): the session that wrote the change does not
  review it.
- **Reading or analysis across many files goes to an agent** that returns only the conclusion, so the main session
  keeps its context.
- **Larger work goes to agents:** `shark:code-writer` writes production code, `shark:code-debugger` finds a cause
  that is not clear, `shark:lead-engineer` merges, and `shark:invariant-guard` checks a diff that touches
  `## Invariants`.
- **Ask the design question before the build.** When two designs are sensible, or a trade-off changes behaviour,
  latency, cost or data safety, ask the owner with a recommendation. A default that you build on is marked "taken by
  default, owner to confirm". Record both in the decisions store (Working rules 6).

### 2. Split, timebox, merge

List every known defect first. A contract step comes before parallel lanes; a lane never decides a shared thing
alone. One module and one cause for each lane. Timebox: 20 min for a lane, 5 to 10 min for a one-file writer, 40 min
for a merge, with one grace of 20 %; only the operator extends. A lane checks only its files; one merge for each
round runs `gate:fast` with the gate runner. Costly runs (`gate:full`, `bench`) come last, one time each.

### 3. Worktrees and test databases

Each parallel build gets its own worktree and a test database copied with `test-db:copy` from a migrated template.
Reuse the database between runs; rebuild from zero only after an edited migration. After a merge or a stop, commit,
remove the worktree and drop its test databases.

### 4. Git rules

| Rule | Reason |
| --- | --- |
| Never `git stash`. | A stash in a shared tree takes the work of another agent. |
| Never `--no-verify`. | The hooks are the gate. |
| Never force push. | Other worktrees build on the shared branch. |
| `git branch -d`. Use `-D` only when `git cherry <target> <branch>` prints no `+` line. | `-d` refuses a branch that is not merged. A branch that landed by cherry-pick or rebase is not merged for git, but `git cherry` shows that each of its commits is on the target. |
| `git worktree remove --force` only on a temporary worktree that you made in this run, or when the only extra files are known leftovers that the merge queue names. | `--force` deletes the work that is not committed in that worktree. |
| Push only when the owner asks. | Push is an owner decision ("Owner rules"). |
| Each commit passes the gate on its own. | `git bisect` stays reliable. |
| One reason for each commit; a refactor never in the same commit as a behaviour change. | A review and a revert stay small. |
| Never push a red gate to a shared branch. | Each lane then starts from a failure. |

### 5. Known defects: fix, then report

**Stay in scope.** Do what the request asks. Keep each public interface (a signature, a type or unit, a file or
wire format, a command, a setting name). List the other defects that you find, each with its failure, and fix them
only when the user asks or when the request needs it and the interface stays.

A defect is known when you can state the failure: the inputs, the state, the wrong result. Fix it in the same
session. The regression test comes first; the fix is its own change. Report the defect, its test (failing, then
passing) and the fix. Ask the owner first only when the fix:

- chooses between two behaviours that the spec does not decide;
- changes a business rule or the default of a setting;
- adds a permission or changes the permission matrix;
- adds an external service or a runtime dependency;
- changes a spec or a behaviour that the owner approved;
- changes a public interface. Recommend the smallest fix that keeps it. Never take this change by default.

### 6. Decisions

A newer decision supersedes an older one: never call the older one "wrong", and never delete it. Record the link
both ways, with the date and the scope. Read each row before you mark it superseded.
The open questions and the decisions live in `.shark/decisions.jsonl`, written only with `decisions.mjs`
(shark:handoff, "The decisions store"); `decide --supersedes <id>` records the link both ways.

### 7. Reports

ASD-STE100 (the output style `shark:asd-ste100`), outcome first, each claim labelled observed or inferred, one
recommendation. A report or a diagram is a Markdown file, never a published page. Name the gate that ran, what is
not verified, and each changed file that is not committed.

### 8. Evaluation first

Measure a baseline before you add complexity. A speed change never degrades correctness. A change that drops data or
uses a cheaper model needs a measured A/B result and the owner's OK.

### 9. Deploy

Restart every worker type, also the outbox relay, before or with a migration. A worker that is not restarted runs
old code against the new schema.

### 10. Agent hygiene

Each brief states the timebox, the grace, the gate, the worktree, the test database and the files that the agent
owns. Wait on completion notices, never in a sleep loop. Give unattended agents only allow-listed tools.

### 11. Pitfalls

The pitfalls table (lane, test-database, type-check and wait-loop traps, with the rule for each) is in the
`shark:operator` reference `pitfalls.md`.

### 12. Existing code is input

The existing code is the input of each change: know its design defects, leave the code that you touch better, and
prefer fewer lines when the complexity and the reading time do not go up (`shark:code-authoring` §7).
<!-- shark:working-rules:end -->
