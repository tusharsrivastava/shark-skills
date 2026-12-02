<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.png">
    <img alt="shark" src="assets/logo-light.png" width="520">
  </picture>
</p>

<p align="center"><b>Running Claude Code like an engineering team: one operator, parallel lanes, audited merges.</b></p>

<p align="center">
  <a href="https://github.com/tusharsrivastava/shark-skills/stargazers"><img alt="GitHub stars" src="https://img.shields.io/github/stars/tusharsrivastava/shark-skills?style=flat&color=0e7490"></a>
  <a href="https://github.com/tusharsrivastava/shark-skills/releases"><img alt="Latest release" src="https://img.shields.io/github/v/release/tusharsrivastava/shark-skills?style=flat&color=0e7490"></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-0e7490?style=flat"></a>
  <a href="https://docs.claude.com/en/docs/claude-code/plugins"><img alt="Claude Code plugin" src="https://img.shields.io/badge/Claude_Code-plugin-0e7490?style=flat&logo=claude&logoColor=white"></a>
</p>

<p align="center">
  <a href="#installation-2-minute-setup">Install</a> •
  <a href="#see-it-in-action">Side pane</a> •
  <a href="#why-shark-exists">Why <b>shark</b></a> •
  <a href="#reference">Reference</a> •
  <a href="#contributing">Contributing</a>
</p>

---

**My Claude Code setup for building real features with a team of agents.**

Using a single Claude Code session for a small fix works fine. Using it for a real feature usually turns into a mess
of conflicting edits, silently dropped rules during merges, half-baked bug patches, and a giant commit at the end.

Throwing more agents at it doesn't fix that on its own. Parallel agents with no shared plan just make code messier, faster.

**shark** is what I ended up with after building a production system this way.

The main session becomes the **operator**. It does small, clear changes itself; for larger work it briefs the
subagents, checks what they hand back, and talks to you. Lanes build in parallel against one shared contract. Every merge gets audited, and every bug
gets a root cause before it gets a fix.

Every rule in here exists because breaking it cost me hours. Steal them. Change them. Make them stricter for your
project.

What is new in 0.4.0, what changed and the known limits: see the
[release notes](https://github.com/tusharsrivastava/shark-skills/releases/tag/v0.4.0).

## See It in Action

<p align="center">
  <img alt="shark-overdrive: the side pane grades the code A+, a design document opens in the reader with its diagrams, two failing tests drop the grade to C, Claude fixes them and the grade goes back to A+, then a waiting decision goes to the prompt" src="assets/overdrive.gif" width="100%">
  <br>
  <sub>A real session, recorded with <a href="https://asciinema.org">asciinema</a>.</sub>
</p>

What happens in those 48 seconds:

1. **`/shark-pane` docks the board.** **Code health** grades the project (quality, architecture, security, known
   issues, tests). **Project** has three tabs: **Questions** lists the decisions that only you can make, **Todo**
   the next tasks, **Backlog** the wishes. **Session** shows tool activity, the last gate and the changed files.
2. **"show me docs/design.md" opens the reader.** The flowchart, the tables, a rule board and a timeline are drawn
   in the terminal, and a band lets you comment section by section.
3. **"run the tests": 2 of 6 fail.** shark records the run, and the grade drops to **C**. A
   security error, an architecture break, an over-complex function or a check that did not run caps the grade in the
   same way.
4. **Claude fixes the bug and runs the tests again: 6 of 6.** The grade goes back to **A+**. The demo project has a
   row for each check (`analyze:full` and `arch:check`), so no check is missing.
5. **Press `1` in Questions.** The prompt now asks Claude to explain that decision: the options, the trade-offs, and
   a recommendation. Press `a` instead to answer it.

The pane only shows what shark's own scripts produce: the grade, the last test run, and the decisions store in
`.shark/decisions.jsonl`. So the pane, the command line and CI always agree.

## Installation (2-minute setup)

### 1. Get the plugin

In Claude Code:

```text
/plugin marketplace add tusharsrivastava/shark-skills
```

```text
/plugin install shark@shark-skills
```

You'll also need git, and Node.js with `npx`. The debugger MCP server runs through it.

### Optional: the shark-overdrive plugin (Claude Code only)

```text
/plugin install shark-overdrive@shark-skills
```

It needs Claude Code 2.1.333 or later. On an older build, the install refuses it.

shark-overdrive puts the state of your session beside the chat, so you see it without asking
([see it in action](#see-it-in-action)):

| Block           | What it shows                                                                                                                                                                                                                       | Keys                                                                         |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| **Code health** | The grade (quality, architecture, security, known issues; any blocker, failing test or check that did not run caps it at C), the last test run, and the new issues in your changes since the session started (or only the uncommitted ones) | `d` details, `h` rescan, `v` session or live, `s` set up, `t` and `o` (several repositories) |
| **Project**     | Three tabs. **Questions**: the open questions and "taken by default" choices in the decisions store (`.shark/decisions.jsonl`, written by `shark:handoff`). **Todo**: the Next list of `HANDOFF.md`. **Backlog**: its Backlog, which the grade never counts | `w` next tab, `1`-`9` explain a question or start an item, `e` explain all, `a` answer |
| **Session**     | Tool activity, the last gate and its time, the changed files and the branch                                                                                                                                                         | `r` refresh                                                                  |

The keys work while the board has the focus (`ctrl+x tab`). When the kit is older than the mod, the header of the board
says `unsupported kit version`, and so does the Code health block. Update the shark plugin to the same version.

It also adds a reader for Markdown files, with diagrams drawn in the terminal and a band to comment section by section:
ask _"show me docs/design.md"_, or run `/shark-read docs/design.md`. `/shark:init` offers the fullscreen TUI that the
side pane is made for. See [`mods/shark-overdrive`](mods/shark-overdrive/README.md).

<details>
<summary><strong>Try it without installing</strong></summary>

```bash
git clone https://github.com/tusharsrivastava/shark-skills
claude --plugin-dir ./shark-skills
```

</details>

<details>
<summary><strong>Turn it on for your whole team</strong></summary>

Add this to `.claude/settings.json` in your repo. Everyone who opens the repo gets the plugin.

```json
{
  "extraKnownMarketplaces": {
    "shark-skills": {
      "source": { "source": "github", "repo": "tusharsrivastava/shark-skills" }
    }
  },
  "enabledPlugins": { "shark@shark-skills": true },
  "outputStyle": "shark:asd-ste100"
}
```

To add the side pane for the team, add `"shark-overdrive@shark-skills": true` next to `shark@shark-skills` in
`enabledPlugins`. Both plugins have one version, so update them together. The pane works only in Claude Code.

To update, run `/plugin marketplace update shark-skills` and start a new session.

</details>

### 2. Run `/shark:init`

You only need to configure it once per project. In your repo, run:

```text
/shark:init
```

It will:

- Find your `AGENTS.md` or `CLAUDE.md`, or create an `AGENTS.md` if you have neither
- Add the sections **shark** needs (commands, invariants, architecture rules, test scope, secrets, docs layout,
  owner rules and session harness) and the working rules, without touching what you already have
- Notice if you already run your own orchestrator, and ask which one leads, so your file never gets two start rules
- Ask for each value it can't find, with a suggested value for each
- Set the project's output style to `shark:asd-ste100` in `.claude/settings.json`, so replies are short, outcome-first
  and end with a summary and action items
- Check the tools behind the hooks, the guards and the debugger for each language of the project (debug adapters,
  the code-health analyzers, rules and baseline), and install the missing ones at pinned versions after your yes
- Set up code health for your stack: complexity for almost every language (Lizard), security rules for Python and
  JS/TS, a tested security analyzer for Go (gosec) and Python (bandit), and the architecture tool you already use
  (dependency-cruiser, import-linter, golangci-lint depguard). A language that nothing checks shows as "not checked",
  never as a good grade

The skills never hardcode a command. They run a key from your `Commands` table, so the same kit works on Python,
JS/TS, Go, or anything with a test command.

#### Setup: install, init, and a session that starts the operator by itself

<p align="center">
  <img alt="shark setup: install the plugin, run /shark:init, and a new session loads the operator by itself" src="assets/demo.gif" width="100%">
  <br>
  <sub>A real session, recorded with <a href="https://asciinema.org">asciinema</a>.</sub>
</p>

<details>
<summary>Example</summary>

```markdown
| Key            | Command                                        | Limit or note  |
| -------------- | ---------------------------------------------- | -------------- |
| `gate:fast`    | `pnpm lint && pnpm tsc --noEmit && vitest run` | At most 5 min. |
| `test <paths>` | `vitest run <paths>`                           |                |
```

When a skill says "run `gate:fast`", this is the line it runs.

</details>

> [!TIP]
> When shark leads, `/shark:init` puts `/shark:operator` in your project file as the session harness, with the line
> `shark-operator-start: on`. The kit then loads it at the start of each session. You don't need to type it every
> time, and your session becomes a full-fledged engineering team. Already use your own orchestration loop? Keep it
> in charge: `/shark:init` writes `shark-operator-start: off`, and **shark** stays on call.

<details>
<summary>Several repositories? Set up a multi-repo workspace</summary>

Run `/shark:init` in a folder that isn't a git repository, and it offers to set it up as a **workspace**: one place
for the shared rules of several repositories. The repositories can live inside the workspace or next to it.

```text
work/
  acme-ws/          ← run /shark:init here, start your sessions here
    AGENTS.md       ← shared rules + a Repositories table
    .claude/settings.json
  api/              ← its own AGENTS.md: commands, gates, secrets (wins for api/)
  web/
```

It will:

- `git init` the workspace (no remote), so its shared files have a history
- Ask for the repositories: in an empty workspace, give it the folder paths (like `../api`) or git URLs to clone into
  the workspace. In a folder that already holds repositories, it finds them and asks which ones to manage
- Write the workspace `AGENTS.md`: a `## Repositories` table (name, path, remote, role), the rules that cross
  repositories, the session harness and the working rules
- Add each repository outside the workspace to `permissions.additionalDirectories` in `.claude/settings.json`, so a
  session in the workspace can read and edit it, and add each repository inside it to `.gitignore`
- Offer to run the normal setup on each repository. A repository's own file wins for its commands and gates, so it
  still works when you open it alone

The hooks know the layout: `deny-secrets` applies the workspace list and the list of the repository that holds each
file, and `wide-commits` checks the repository that a `cd` before `gh pr create` names.

</details>

<details>
<summary>Prefer to set it up by hand?</summary>

Copy [`AGENTS.md`](AGENTS.md) to your repo root and fill in the sections at the top. Already have a `CLAUDE.md`?
Merge the sections into it. Claude Code only reads `AGENTS.md` when there's no `CLAUDE.md`, or when the
`claude-md-and-agents-md` setting is on.

</details>

### 3. That's it. You're running a team now.

## Why **shark** Exists

Before building **shark**, I built [baseline](https://github.com/friedbotstudio/baseline), but it became too bulky
for newer and improved coding models. **shark** skills are lean, and they scale in parallel without impacting the
code quality I yearn for.

**shark** turns your harness into a lean, mean coding machine.

### #1: The Agents Stepped On Each Other

> "Adding manpower to a late software project makes it later."
>
> Fred Brooks, _The Mythical Man-Month_

**The Problem**: You run three agents in parallel. It looks three times faster. Then you merge. Two agents changed
the name of the same function. A third agent made its own version of an event. The merge takes a third of your
afternoon.

**The Fix**: Write a contract before you split the work. One agent writes the round contract in 5 to 10 minutes.
The contract gives each shared name one owner file. It lists each writer and each reader of each event. It sets the
boundaries of each lane. Each lane reads the contract first. When a lane finds a shared item, it stops and reports.
It does not decide alone.

- [`/shark:operator`](./skills/operator/SKILL.md) does the contract step and writes the briefs.
- [`shark:code-writer`](./agents/code-writer.md) builds one lane in its own worktree. It writes the test first.
- [`shark:lead-engineer`](./agents/lead-engineer.md) merges the lanes. It checks each lane against the contract.

### #2: A Refactor Missed Some Business Rules

> "If you don't see the use of it, I certainly won't let you clear it away."
>
> G.K. Chesterton, _The Thing_

**The Problem**: Rules hide in small places: a guard clause, a branch in a helper, a check from an old incident. A
rewrite or a merge removes one of them. All the tests still pass. You find the problem in production.

**The Fix**: Write your invariants one time. Then check each diff against them. Do not remove a rule until you know
why it is there.

- [`shark:invariant-guard`](./agents/invariant-guard.md) compares a diff with your `## Invariants`. It reports each
  break with `file:line` evidence. It is read-only, so it cannot change your code.
- [`/shark:merge-audit`](./skills/merge-audit/SKILL.md) checks each merge against the patch notes. A different
  agent does the audit, not the agent that did the merge.
- [`/shark:port-audit`](./skills/port-audit/SKILL.md) finds the rules that a rewrite removed.
  [`/shark:patch-fanout`](./skills/patch-fanout/SKILL.md) puts them back, in parallel.

<details>
<summary>Example invariants</summary>

- **Tenant isolation.** Each query on tenant data runs inside a tenant context.
- **Money.** Money is an integer of minor units with a currency. Never a float.
- **Idempotency.** A retried request with the same key gives the same result. It makes one change only.
- **One unit of work.** A write, its event and its job commit in one transaction.

</details>

### #3: Production Is On Fire And You're On The Call

> "Quit thinking and look."
>
> David J. Agans, _Debugging: The 9 Indispensable Rules_

**The Problem**: You ask an agent to fix a bug. The agent reads the code and makes a guess. It changes the code at
the symptom. Two days later, the bug occurs again with a new stack trace.

**The Fix**: Find the cause first. Fix it second. Two different agents do these two tasks.

[`shark:code-debugger`](./agents/code-debugger.md) runs your program in a real step-through debugger (Python,
JS/TS, Go, Rust, Java, .NET, C/C++). It records the real values. It gives you three items: the root cause, a
failing regression test, and a fix spec. Then `shark:code-writer` changes the production code.

A bug report with one symptom takes the direct path: a failing test first, then the fix. A report with two or more
symptoms, or a defect in twin code paths, gets more. The operator writes the properties that the report breaks,
plus four default properties (scope isolation, guard preservation, twin equivalence, input forms). It splits them
into zones, and one `shark:code-debugger` investigates each zone in parallel, in its own copy of the repository. A
merge debugger combines the zones and closes the spec with [`/shark:solution-spec`](./skills/solution-spec/SKILL.md):
each behaviour decision is a row with a test. Then a Sonnet `shark:code-writer` builds it. Scripts check each step:
`rca-gate.mjs` refuses an RCA with an open cell or an open spec.

[`/shark:debug-rca`](./skills/debug-rca/SKILL.md) contains the method. You can also use it yourself.

### #4: One Giant Commit At The End

> "Make the change easy (warning: this may be hard), then make the easy change."
>
> Kent Beck

**The Problem**: An agent works for a long time. It changes the structure of the code and adds three behaviours.
All of it goes into one commit of 4,000 lines. Nobody can review it. You cannot revert one part of it. `git bisect`
cannot find the bad change.

**The Fix**: Change the structure first, in its own commit. Then change the behaviour, in a different commit.

[`/shark:commit-blocks`](./skills/commit-blocks/SKILL.md) splits the working tree into conventional commits. Each
commit has one reason. A refactor and a behaviour change never share a commit. A script checks that each commit
passes the gate, that each `refactor:` commit keeps the tests, and that the split lost no line. Thus `git bisect`
works on your history. A commit that already holds many reasons can be split after the fact.

### #5: Hours Spent Finding One Blocker At A Time

> "How does a project get to be a year late? ... One day at a time."
>
> Fred Brooks, _The Mythical Man-Month_

**The Problem**: The agent runs the slow end-to-end flow. It finds one failure and fixes it. Then it runs the flow
again and finds the next failure. Each cycle takes 20 minutes. The estimate grows by hours, and nobody sees it.

**The Fix**: Find all the known defects first, with one static scan. Then fix them in rounds.

- [`/shark:goal-loop`](./skills/goal-loop/SKILL.md) sorts the failing scenarios and writes the contract. It fixes
  them in lanes, merges one time, and runs the flow again.
- Each agent has a timebox: 20 minutes for a lane. It gets one grace period of 20% to complete its current step.
- The costly checks run last, one time each: `gate:full`, integration tests and benchmarks.

> [!TIP]
> The `Working rules` section of [`AGENTS.md`](AGENTS.md) lists all the rules. Each rule names the failure that it
> prevents. An example: `pytest` with a folder and a file in that folder collects only the file.

### Summary

AI made writing code cheap, but the engineering is still expensive. With **shark**, you can build production-grade
systems with confidence: systems that are well written, well documented, and easy to debug when production is on
fire. That's not vibe coding. That's real engineering. It is my decade of experience building and maintaining
production-scale systems, distilled into this setup.

## What Guards Your Commits

These checks run when your project opted in to code-health: an `analyze:file` or `analyze:diff` row in `## Commands`
(`/shark:init` adds it). The setting `hook.review: off` in `## Quality budgets` turns off the review notice and the
commit gate. The setting `hook.grade: off` turns off the background grade.

- **The commit gate.** Before `git commit`, the hook `stale-checks` checks two facts. The source files of the commit
  were reviewed since their last edit, and the tests ran on this code. If one is missing, it refuses the first try
  and names the command to run. The same state again asks you, so a check that cannot run never locks a commit.
  Failing tests and open findings ask you at once. A `git push` and a `gh pr create` ask you about files that are not
  reviewed and about open findings.
- **The test record.** The hook `test-results` records each test command in `.git/shark-health/tests.json`. The state
  of the code is red, green or stale (the code changed after the run). A green run of only some tests is partial
  (`◐ part` in the pane). It clears a red run only when it covers all the paths of that run.
- **A red run with no test result.** A failed exit with no summary and no failure line (a wrong flag) stays red until
  the whole gate passes. If it was no test failure, record why: `health.mjs tests dismiss <run> --reason <text>`. The
  gate names the run. A run with a test result cannot be dismissed.
- **A red run in a folder that shark does not know.** Shark reads `P=/path; cd "$P"` when the same command sets the
  value. When the folder is still not known (`cd "$DIR"` from outside the command), a red run there puts the record of
  this repository in doubt. The commit gate then refuses the commit, with the command. Run the tests here again, or, if
  that run was in another repository, dismiss the doubt with a reason.
- **Test what you commit.** `verify-staged.mjs "<test command>"` of
  [`/shark:commit-blocks`](./skills/commit-blocks/SKILL.md) runs the tests on `HEAD` plus the staged change, in a
  temporary worktree. Your branch, your index and your working folder do not change. Run `git add` in its own
  command, so that the gate sees what you commit.
- **The background grade.** The main session ends its turn with no notice and no pending task. Then the hook
  `health-review` starts `health.mjs grade` in the background if the last grade is stale. It costs no tokens, and the
  turn does not wait. It never starts before the first grade of a repository.
- **Known defects, wishes and limits.** In `HANDOFF.md`, each **Queue** line is a known defect, and it costs
  5 points of known issues (`grade.queued`). The **Backlog** holds wishes, and the grade never counts them. **Left
  open on purpose** holds accepted limits, each with the condition that opens it again. It is never scored.

| Hook | Event | What it does |
| --- | --- | --- |
| [`deny-secrets`](./hooks/deny-secrets.mjs) | Before Read, Edit, MultiEdit, Write, NotebookEdit, Grep and Bash; before each `mcp-debugger` call and `show_document` | Refuses a call on a secret file of your `## Secrets` section. |
| [`wide-commits`](./hooks/wide-commits.mjs) | Before Bash | Asks you before `gh pr create` when a commit changes 6 files or more. |
| [`stale-checks`](./hooks/stale-checks.mjs) | Before Bash | The commit gate: `git commit`, `git push` and `gh pr create`. |
| [`health-review`](./hooks/health-review.mjs) | Session start; end of a turn; end of `shark:code-writer` and `shark:lead-engineer` | Records the review base, tells what is not reviewed, starts the background grade. It never blocks. |
| [`operator-start`](./hooks/operator-start.mjs) | Session start | Loads `/shark:operator` when the marker line says `on`. |
| [`test-results`](./hooks/test-results.mjs) | After Bash, also when the command fails | Records the last test run. |

## Reference

### Session

- **[/shark:init](./skills/init/SKILL.md)**: Set up a project once. Brings your `AGENTS.md` or `CLAUDE.md` in line
  with the **shark** template, so every session starts with the operator, or with your own orchestrator if you keep
  it. Sets the `shark:asd-ste100` output style for the project. Checks and sets up the debugger and code-health tools
  for each language. In a folder that isn't a repository, sets up a multi-repo workspace for the repositories you
  name.
- **[/shark:doctor](./skills/doctor/SKILL.md)**: Check the shark tools at any time: the debugger, the debug adapters,
  the code-health analyzers, rules and baseline. Installs the pinned fixes into one shark tool folder (the plugin data
  folder), never into your system Python or your project environment.
- **[/shark:operator](./skills/operator/SKILL.md)**: Run the session. Sets the mode, writes the briefs, routes the
  work to agents, and checks what comes back. Loads by itself when your `## Session harness` has the line
  `shark-operator-start: on`.
- **[/shark:handoff](./skills/handoff/SKILL.md)**: Record and prune the handoff file, so the next session picks up
  where this one stopped.

### Build and merge

**Skills**

- **[/shark:goal-loop](./skills/goal-loop/SKILL.md)**: Fix rounds toward one goal across N failing scenarios:
  classify, contract, fix in lanes, merge, run again.
- **[/shark:patch-fanout](./skills/patch-fanout/SKILL.md)**: Port many independent patches in parallel, one agent
  and one branch each.
- **[/shark:lead-merge](./skills/lead-merge/SKILL.md)**: Merge patch branches in batches from a queue file.
- **[/shark:merge-audit](./skills/merge-audit/SKILL.md)**: Review each merge against the patch notes and your
  invariants.
- **[/shark:port-audit](./skills/port-audit/SKILL.md)**: Find the rules a rewrite lost, by auditing the commits that
  deleted them.
- **[/shark:commit-blocks](./skills/commit-blocks/SKILL.md)**: Split a working tree into conventional commits that
  each pass the gate.
- **[/shark:code-authoring](./skills/code-authoring/SKILL.md)**: The writing rules of `code-writer` and
  `lead-engineer`: regression safety with a test baseline, scope, test first, logging, comments.
- **[/shark:solution-spec](./skills/solution-spec/SKILL.md)**: Close a spec before a Sonnet writer builds it: the
  guards on the path, a behaviour table with a test for each row, the decisions, an adversarial check.
- **[/shark:code-health](./skills/code-health/SKILL.md)**: A review of the new security, complexity and architecture
  findings, from the analyzers that AGENTS.md names (Opengrep, Lizard, any SARIF tool), against a committed baseline.
  At the end of a turn, a notice says what is not reviewed. A commit of work that is not reviewed or not tested is
  stopped (see [What guards your commits](#what-guards-your-commits)).

**Agents**

- **[shark:code-writer](./agents/code-writer.md)**: Turn a spec or a fix spec into production code, test first.
- **[shark:lead-engineer](./agents/lead-engineer.md)**: Merge parallel lanes, check them against the round
  contract, and run `gate:fast`.

### Debug and design

**Skills**

- **[/shark:debug-rca](./skills/debug-rca/SKILL.md)**: Step through the running program and write a root-cause
  analysis from observed values.
- **[/shark:system-design](./skills/system-design/SKILL.md)**: Check a design: SOLID, typed state, one rule in one
  place, pinned contracts, evaluation first.

**Agents**

- **[shark:code-debugger](./agents/code-debugger.md)**: Find the root cause in the debugger, then write a failing
  regression test and a fix spec.
- **[shark:invariant-guard](./agents/invariant-guard.md)**: Audit a diff against your invariants, read-only, with
  `file:line` evidence.
- **[shark:architect](./agents/architect.md)**: Senior read-only review of the architecture, the code and its
  math. Costly, so save it for big designs.

### Review

**Skills**

- **[/shark:review](./skills/review/SKILL.md)**: Review a diff, a branch or a pull request to one standard: approve
  when the change makes the code health better, never when it makes it worse. A fresh reviewer agent, proved
  Blockers, labelled Nits, one verdict that a script checks, you in the loop, and a calibration log so each review
  learns how you judge. Posts through your PR pointer: by hand, a CLI such as `gh`, or a connector.

**Agents**

- **[shark:reviewer](./agents/reviewer.md)**: Reads the change with fresh eyes: intent, design first, every line,
  a proof for each Blocker, then the verdict. In refute mode, it tries to disprove the Blockers of another review.

### Docs and upkeep

**Skills**

- **[/shark:cookbook-writing](./skills/cookbook-writing/SKILL.md)**: The method and reading-level script for
  tutorial chapters.
- **[/shark:gitignore](./skills/gitignore/SKILL.md)**: Create or refresh `.gitignore` from gitignore.io without
  losing your own rules.

**Agents**

- **[shark:doc-writer](./agents/doc-writer.md)**: Write specs, design notes, findings reports and runbooks.
- **[shark:cookbook-writer](./agents/cookbook-writer.md)**: Write tutorial chapters and check their reading level.

### Also in the box

- **[deny-secrets hook](./hooks/deny-secrets.mjs)**: Refuses Read, Edit, Write, Grep and Bash calls on the secret
  files that your `## Secrets` section lists. It also covers the calls of the debugger (`mcp-debugger`) and the reader
  tool of shark-overdrive (`show_document`). The default list has `.env`, `*.pem` and similar files. Example files
  (`.env.example` and similar) always stay readable, so agents still learn the setting names. In a workspace, the
  list of the repository that holds a file applies too.
- **[operator-start hook](./hooks/operator-start.mjs)**: At each session start (also after `/compact`), loads
  `/shark:operator` when your `## Session harness` has the line `shark-operator-start: on`. The line `off` stops it.
  With no line, only the kit's own sentence "Invoke `/shark:operator` first" starts it. The model does not need to
  do it.
- **[wide-commits hook](./hooks/wide-commits.mjs)**: Before `gh pr create`, asks you when a commit of the branch
  changes 6 or more files (lock files and pure renames do not count). Set `SHARK_WIDE_COMMIT_FILES` to change the
  limit, or to `0` to turn it off.
- **[stale-checks hook](./hooks/stale-checks.mjs)**: The commit gate. See [What guards your commits](#what-guards-your-commits).
- **[health-review hook](./hooks/health-review.mjs)**: At the end of a turn, tells the agent what code-health did not
  review, and starts a grade in the background.
- **[test-results hook](./hooks/test-results.mjs)**: Records the last test run, so a failing test caps the grade at C.
- **[mcp-debugger](https://github.com/debugmcp/mcp-debugger)**: The MCP server behind `shark:code-debugger`. Real
  breakpoints, stepping and variable reads for Python, JS/TS, Go, Rust, Java, .NET and C/C++. It writes its log to
  `.claude/mcp-debugger.log`, so add that to your `.gitignore`.
- **[shark:asd-ste100](./output-styles/asd-ste100.md)**: An output style in Simplified Technical English. Short
  sentences, outcome first, observed and inferred claims labelled. Your agents' reports stop rambling.
- **[AGENTS.md](AGENTS.md)**: The project template, with the working rules. `/shark:init` applies it for you.

## Contributing

Issues and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) first. The short version: no project
values, no stack lock-in, and commands named by their `AGENTS.md` key. Test your change with
`claude --plugin-dir <kit folder>` in a project that has a filled `AGENTS.md`.

Found a security problem? Follow [SECURITY.md](SECURITY.md), and don't open a public issue.

## License

[MIT](LICENSE). The `AGENTS.md` template and the logo in `assets/` are
[CC0](https://creativecommons.org/publicdomain/zero/1.0/), so you can copy them with no notice at all.

ASD-STE100 and Simplified Technical English are trademarks of ASD, Brussels. **shark** isn't affiliated with ASD. The
debugger is [`@debugmcp/mcp-debugger`](https://github.com/debugmcp/mcp-debugger) (MIT). It runs through `npx` and
isn't bundled.
