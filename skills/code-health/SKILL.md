---
name: code-health
description: New security, complexity and architecture findings in your changes - how to run the code-health review when the stale notice comes at the end of a turn, fix each finding or accept it on purpose, and run the check for a diff. Use with shark:code-authoring when you write or correct code in a project whose AGENTS.md has analyze rows.
---

# Code health

A project that opts in names its analyzers in AGENTS.md (`## Commands`: `analyze:file`, `analyze:diff`,
`arch:check`, `analyze:full`) and its limits in `## Quality budgets`. Shark runs them and shows you only what is
**new**: a finding that is not in the committed baseline, not allowed on purpose, and not in the file at the commit
where your session started. Old debt never shows. AGENTS.md wins over a rule here.

## 1. When you finish: the review

When the main session stops, or when `shark:code-writer` or `shark:lead-engineer` ends, the shark hook `health-review`
computes which changed source files were not reviewed since their last edit (also changes that you committed). It runs
no analyzer and does not block. When something is stale, it tells you one time for each state, with the command. The hook prints nothing when nothing is stale, or when it already gave the same notice; `review` itself always prints one result line. You
decide:

- **The work is done:** run the review now:

  ```bash
  node "${CLAUDE_PLUGIN_ROOT:-<directory of this skill>/../..}/skills/code-health/scripts/health.mjs" review --base <the base in the notice>
  ```

- **You are in the middle of the work:** say "code-health review: later" and go on. The hook is silent while a background
  task or a scheduled wake-up is pending.

"Later" ends at `git commit`: a commit with a failing test breaks bisect. The hook `stale-checks` refuses the first try
when the source files of the commit are not reviewed, or when no test ran since the last edit (in a project with a test
row or a recorded run), and names what to run. The same state again, failing tests, or open findings ask the user. When the
staged source is not the working folder (a part of a split), the tests must have passed on the staged part alone: run
`verify-staged.mjs "<test command>"` (`shark:commit-blocks`). Run `git add` of a part in its own command, so that the gate
can see it. A green `verify-staged` run also counts when the whole change is staged. A part of a `gate:*` row counts
only when it is a test runner or prints a summary (`make check-format` and `npm run test:types` need the summary); the
whole row in one command always counts. A run with errors, files that
did not load, a failed build or cancelled tests is never green, and a run of 0 tests is not green. A green run of some
tests is green; its coverage is `partial`. It clears a red run only when its paths hold all paths of the red run. A run
with a flag or an environment variable that shark does not know clears only a run with the same text, and a red run
with such a flag and with test counts is cleared only by the same text, or by an edit. A failed exit with no summary
and no failure line (for example a wrong flag) is red with no test result, until the whole gate, or the same command,
passes. If it was no test failure, record why: `health.mjs tests dismiss <run> --reason <text>`; the gate names the run.
A run with a test result cannot be dismissed, and a dismissed run is never green.

**What counts as code for the tests** (D-20261216-1bbc): every file that git tracks, and each new file that git does not
ignore, except `*.md`, the files in `.shark/` and the entries of the owner ignore list. An edit of a `.yaml`, `.tf`,
`.sh` or image file makes a test run stale, and a commit of only such a file is tested too. A file that a test or the
gate writes into the working folder counts too: put it in `.gitignore`. When the gate prints `tests: stale` or
`tests: red`, run `health.mjs tests why`: it names the red runs, or each file that changed since the last test run.
If a named file cannot change a test result, never edit `.shark/test-ignore.jsonl` yourself:

1. Ask the owner, with the glob and the reason: `decisions.mjs ask --question "Ignore <glob> for the tests? <reason>"`.
   To suggest several entries (`shark:init`, `shark:doctor`), start from `health.mjs tests ignore candidates`: it lists
   the files that count and are no source file and no test-folder file, in globs that `add` accepts. Suggest only a
   glob that no test, build step or test tool reads (a bot config, a licence, a picture of the README), each with
   its reason; never a file that a test or the gate reads. Ask once for all, and record the owner's answer as one
   decision that names each approved glob (`decisions.mjs decide --question "<each glob>" --answer "<the answer>" --by owner`).
2. After the owner answers yes, run `health.mjs tests ignore add <glob> --reason "<why>" --decision <id>`. The command
   refuses a decision that the owner did not answer or that does not name the glob, a glob that matches a source file
   or a file in a test folder, and a glob that matches no tracked file.
3. Commit `.shark/test-ignore.jsonl`. `tests ignore remove <glob> --reason "<why>"` needs no decision.

Shark reads the text of the command: it does not see a `git commit` or a test in `sh -c '...'`, `eval`, an alias or a shell
function, and a test in an unknown folder (`cd "$DIR"` with `DIR` from outside the command; a literal `DIR=/path` in
the same command gives the folder) counts in no repository; when such a run is red, shark says so
at once, and puts a doubt in the record of the repository of the hook (what ran, when, a run id). While the doubt stands, the record is not green: the
commit gate refuses a commit of source files, with the command and the dismiss command, in the way that it treats a red run with no test
result, and the grade shows the run as a red run with no test result. A later run of the whole suite in this repository (green or red), a dismissal with a reason
(`tests dismiss <id> --reason <text>`) or the next source edit ends the doubt. A push and a pull request do not look at it. A commit in an unknown folder is checked in each repository that the command can mean (the
session, the folders that it names, the workspace): the gate speaks only when one of them has a reason, it asks when there
are more than 5, and it stops after 4 seconds. The gate also does not see a commit that another program starts (`env git
commit`), a commit in `"$(...)"`, and a folder that `command cd` changes. The review reads the files of the working folder, also for a part. A
`git push` and a `gh pr create` ask for stale files and open findings. Stale is computed from the content of the files, the rows, the budgets, the rules and the accepted
findings (size and change time only for a rule file over 1 MB), so a commit of reviewed work stays reviewed. In a multi-repo workspace each repository in `## Repositories`
counts, with its own project file. `hook.review: off` turns both hooks off.

When the main session ends its turn with no notice and no pending task, the same hook starts `health.mjs grade` in the
background if the last grade is stale. It costs no tokens and the turn does not wait; `hook.grade: off` turns it off, and it
never starts before the first grade of a repository. A grade and its analyzers end after 20 minutes, and no second one
starts while one lives. A grade does not replace the review or the tests.

The review prints its result and the next step:

```text
code-health: 2 new in src/billing/invoice.py (budget: ccn 10)
1. ERROR sec/sql-string-concat  L42  SQL text built from a value at run time ...
   Fix: use a bound parameter, for example execute("... WHERE id = ?", (value,)).
   id: 3f9c0a12b4de
2. WARN  cx/ccn  L60  `apply_discounts` ccn 9 -> 14 (budget 10).
   Fix: see complexity-playbook.md (guard clauses, extract function, table-driven rules).
   id: 8a71c3e09f42
+0 more. Not verified: none.
```

Treat a digest like a failing test:

1. **Fix it before you finish.** An `ERROR` is a defect that you made. Fix the code, not the rule. The fix hint
   names the safe form. For complexity, use [references/complexity-playbook.md](references/complexity-playbook.md).
2. **Or accept it on purpose**, only when the finding is a false positive or the brief asks for this exact code:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT:-<directory of this skill>/../..}/skills/code-health/scripts/health.mjs" baseline allow <id> --reason "<why>" [--lane <lane name>]
   ```

   A lane always gives `--lane`: lanes never write `.shark/health-baseline.json`. The lead folds lane entries into
   the baseline at merge, and lists each one in the merge log. "It was faster" is not a reason.
3. **The user gave this exact code:** do not change it on your own. Name the open finding and its fix in your report, and
   ask. The commit gate holds the finding until then.
4. **A layer violation (`arch/...`) is a shared decision.** Do not change the architecture rule and do not allow
   it. Return it to your caller with the import that you need and why.

A file that a tool generates (its header says "do not edit") is not yours to fix: mark it in `.gitattributes` with
`<path> linguist-generated=true`, and the review and the grade skip it. Never mark a file that people edit.

A digest about a line that you did not change is still yours when your change caused it (for example, a function
that crossed the complexity budget because you added a branch).

`code-health: not verified (...)` means that an analyzer is missing, crashed or timed out. Continue, and write
"code-health: not verified" with the reason in your report. Never report the code as checked.

## 2. Your report, and the check by hand

To check a branch (for example before a merge), or when `hook.review` is `off`:

```bash
node "${CLAUDE_PLUGIN_ROOT:-<directory of this skill>/../..}/skills/code-health/scripts/health.mjs" diff --base <the commit where your work started>
```

Exit 0: nothing new. Exit 1: the digest lists what is new; fix it or allow it as above. Exit 3: the project has no
analyze row (say "code-health: not configured"). Exit 4: an analyzer failed (say "code-health: not verified").
Your report has one line: `Code health: <n> new, <n> allowed (ids and reasons), not verified: <items or none>`.

## 3. Commands

| Command | Does |
| --- | --- |
| `health.mjs file <path> [--base <ref>]` | New findings of one file (what the hook runs). |
| `health.mjs review [--base <ref>] [--status] [--json]` | Runs the review of the changes since the base and records it. `--status` runs no analyzer: the stale files and the open findings. An incomplete run records nothing. `--json` adds `status`: `not-set-up`, `findings`, `not-verified`, `stale` or `clean`, the first that applies. |
| `health.mjs diff [--base <ref>]` | New findings of all changed files, plus `arch:check`. |
| `health.mjs baseline record` | Records the committed baseline (`.shark/health-baseline.json`) from the current code. |
| `health.mjs baseline compare [--base <ref>]` | New, worsened and fixed findings. |
| `health.mjs baseline allow <id> --reason <text> [--lane <name>]` | Accepts one finding on purpose. |
| `health.mjs baseline fold` | Moves the lane allow files into the baseline (the lead, at merge). |
| `health.mjs sarif --out <file> [--only sec,arch,cx]` | Merged SARIF for CI, GitHub code scanning or SonarQube. |
| `health.mjs tests dismiss <run> --reason <text>` | Marks one red run that has no test result, or one doubt (a red run in an unknown folder), as no test failure, until the next source edit. Exit 1 for a run with a test result. |
| `health.mjs tests why [--json]` | Why the test state of the code is what it is: the red runs, or each file that counts for the tests and changed since the last test run, with the ignore command for a file that is no source file. |
| `health.mjs tests ignore add <glob> --reason <text> --decision <id>` | Adds an entry to the owner ignore list `.shark/test-ignore.jsonl`, the only writer of the file. Needs a decision that the owner answered and that names the glob. `remove <glob> --reason <text>` takes an entry out; `list` shows the entries; `candidates` lists, and changes nothing, the files that an entry can name, grouped into globs that `add` accepts. Exit 2 on a refusal. |
| `health.mjs gate <key> [<value> ...] [--repo <name>] [--timeout <minutes>] [--keep-going] [--json]` | Runs the steps of a `gate:*` or `test` row (`fast` is `gate:fast`; the values fill the placeholder) one after the other, with the full output in `.git/shark-health/gate/<key>-<time>/step-<n>.log`, and records each step that ended with an exit code, so `go test ./...` is green by its own exit code. It stops at the first failed step (`--keep-going` runs all), and drops a step that ran while the source changed, a timed-out step and an interrupted step. The limit is 10 minutes; the runner refuses a key whose last run took longer, until you give `--timeout` after the owner's OK. Run it with a Bash timeout of 600000 ms, or in the background. Exit: 0 passed, 1 failed, 2 usage, 3 row missing, 4 runner error, 124 timeout, 130 or 143 signal. The hook records a raw test command as the fallback. Never give it to `verify-staged`. |
| `health.mjs rules add` | Copies the starter rules for the languages of the project to `.shark/rules/`. Keeps a rule file that exists. |
| `health.mjs grade [--force] [--json]` | Grades the repository A+ to F for code quality, architecture, security and known issues, and overall (`grade.mjs` holds the rule). Cached in `.git/shark-health/grade.json` for the same `HEAD`, working tree, rows and budgets for `grade.max_age_min`; `--force` scans again; `--cached` never scans and marks the last grade `stale` when something changed. A result with a failed check is not cached. Known issues scans the source for FIXME, HACK, XXX and BUG comments, and adds the handoff Queue (known defects only; the Backlog never counts) and the accepted findings; it finds only what is written down. Quality also loses a point for each percent of duplicate code over `grade.duplicate_over`, when `analyze:full` runs `lizard -Eduplicate`; without it, the reason says "duplication not measured". In a project with a `gate:*` row, only a run of the gate makes the code tested. A dimension without its row shows no grade and names the row; there is no overall grade without quality or security data. A score rounds down, so 100 means that nothing cost points. The overall grade is at most one band above the worst dimension; when that lowers it, `limitedBy` names the dimension, and `limitedByNames` gives the dimension names alone. Any blocker caps the overall grade at C and is named in `cappedBy`: a security finding at or above `security.block` (default `error`), an `arch:check` break, a function over `ccn.block`, a main language that no security analyzer checks, a check that was not performed (a missing row, a row with no command for the dimension, or a failed analyzer, in any dimension; named in `notPerformed`), or failing tests in the last recorded test run (the hook `test-results` records each test command's pass and fail counts in `.git/shark-health/tests.json`; `tests` in the output). A piped run is green by its text only with the whole summary (the pass line and the fail line of its runner); else it is recorded as not counted (`cut`); it caps the grade only when a failure is still visible in its output (`failing tests (output cut)`). A run without a summary counts by its exit code when that is the test's own (no pipe, list or group); a failed exit is red. `tests.state` is `green`, `red` or `stale` for the code as it is now. A green state has `tests.coverage`: `whole` when a command of a gate row passed as the row has it, also with flags that change only the output (without a `gate:*` row: a bare test runner), else `partial`, and then the text says "tests green (partial run)". `tests.verdict` is the one verdict for a display: `red`, else `old` (a stale state, or a cut run with an exit that is not ok), else `partial`, else `green`. `tests.dismissed` lists each dismissed run with its reason. The coverage changes no grade and no cap. |
| `health.mjs project [--json]` | The project file's facts (root, repositories, `gradeRepos`, commands; `gradeRepos` is the repositories to grade: the listed ones, else the project folder), as every reader of the kit sees them: each section from CLAUDE.md first, then AGENTS.md. |
| `health.mjs paths [--json]` | The absolute paths of the kit and the work tree: `reviewHook`, `decisionsScript`, `testsFile` (the test record) and `operatorDir` (the operator markers). The git folder is the one of this work tree, also for a linked work tree or a subfolder. |
| `health.mjs operator status --session <id> [--json]` | Tells if the kit started the operator for the session: `operator.on` is true only when the marker of that session in `operatorDir` names it. A missing, foreign or unreadable marker is off. |
| `health.mjs tips [--json]` | The 8 short rules of the kit, in order, from `skills/operator/references/tips.json`, for a display that shows one in turn. |
| `health.mjs handoff [--json]` | The open Next items, the Queue size and items, and the Backlog items, for the side pane: of the task store `.shark/tasks.jsonl` when it has items, else of the handoff file. |

Exit codes: 0 clean, 1 new findings, 2 usage error, 3 a command row is missing in AGENTS.md, 4 an analyzer crashed
or timed out.

## 4. Set it up in a project

`/shark:init` does this setup and checks it (`skills/init/scripts/doctor.mjs`). By hand: add the rows to AGENTS.md ›
Commands, and run `health.mjs rules add` to copy the starter rules of this skill to `.shark/rules/`. To keep the rows
on one machine only, put the same `## Commands` and `## Quality budgets` tables in `.shark/local/AGENTS.md`: its rows
and budgets win over AGENTS.md, key by key. Git must ignore `.shark/local/` (init adds the `.gitignore` line); the rest of
`.shark/` (the rules and the baseline) is shared and committed. The older names `AGENTS.local.md` and `CLAUDE.local.md`
still work when `.shark/local/AGENTS.md` does not exist.

**Security for each language.** The opengrep starter rules cover Python, JS/TS, Go and Rust. For another main language, add its
security analyzer to `analyze:full`, or the grade shows security as "not checked for <language>" (never a score for code
that nothing checked). Tested with real SARIF output (2026-11-29):

| Language | Analyzer (licence) | `analyze:full` | `analyze:file` |
| --- | --- | --- | --- |
| Go | gosec 2.30.0 (Apache-2.0), next to the starter rules | `gosec -fmt sarif -no-fail ./...` | none: gosec checks whole packages only |
| Python | bandit 1.9.4 (Apache-2.0), next to the starter rules | `bandit -f sarif -q -r .` | `bandit -f sarif -q {file}` |

Other languages: write opengrep rules with `references/rule-authoring.md`, or add any tool that writes SARIF (it is
trusted to cover every language). `doctor.mjs` names the analyzer and its pinned install for each main language.

| Key | Example (Python and TS) |
| --- | --- |
| `analyze:file` | `opengrep scan --quiet --disable-version-check -f .shark/rules --sarif-output={out} {file}` and `lizard --csv {file}` |
| `analyze:diff` | none (shark runs `analyze:file` on each changed file) |
| `analyze:full` | `opengrep scan --quiet --disable-version-check -f .shark/rules --sarif-output={out} .` and `lizard -Eduplicate --csv -x './.claude/worktrees/*' .` |
| `arch:check` | `npx depcruise --output-type json .` (dependency-cruiser), `lint-imports` (import-linter), `golangci-lint run --enable-only depguard --show-stats=false --output.sarif.path stdout ./...` (golangci-lint v2), or any tool that writes SARIF. `health.mjs` converts the dependency-cruiser JSON and the import-linter report to SARIF |

- `/shark:doctor` installs Opengrep (the release binary, with its SHA-256 checked) and Lizard (hash checked) into the
  shark tool folder, and shark runs them from there with no PATH setup. Never install Opengrep from PyPI (a
  malicious package uses the name). Keep
  `--disable-version-check`. Do not use `--experimental`: in 1.33.1 it found nothing on the starter rules.
- One Opengrep 1.x scan of one file takes about 2 s, mostly start-up (p95 2.2 to 2.3 s, measured 2026-11-21). Shark
  scans the file and its base version in parallel. The review runs one time when you finish, not after each edit:
  per-edit checks cost tokens and wake-ups and changed no result in the cost check (2026-11-25).
- Use `lizard --csv`: the XML format has no end line and no parameter count.
- Write your own rules ([references/rule-authoring.md](references/rule-authoring.md)). Never copy rules from the
  Semgrep registry: their license does not allow distribution.
- Commit `.shark/health-baseline.json` after `baseline record`. A project with no baseline still works: shark then
  compares each file with its content at the start of the session.

The digest format and its limits are in [references/digest-format.md](references/digest-format.md).
