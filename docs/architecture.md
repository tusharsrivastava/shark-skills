# shark kit and shark-overdrive

**Outcome:** the shark kit (`shark-skills`) holds what shark does, and it works in any agent. shark-overdrive is a
Claude mods interface that runs the kit's scripts and draws what they give. The two places where the pane computed
facts itself (test results, the handoff file) moved into the kit on 2026-11-29; see "Closed gaps".

Labels: **observed** = read in the code on 2026-11-29; **inferred** = my reading of the design.

## The layers

```mermaid
flowchart TD
  P[shark-overdrive: side pane, reader, status line] -->|fills a prompt line| U[Person]
  P -->|runs, reads the JSON| K[Kit scripts: health, grade, decisions, doctor]
  U -->|asks, answers| M[Model in any agent]
  S[Kit skills, agents, output style] -->|say how to work| M
  H[Kit hooks: secrets guard, stale notice, commit gate] -->|guard each step| M
  M -->|runs| K
  K -->|the only writer| R[Repository state: AGENTS.md, HANDOFF.md, .shark/]
```

How to read it (observed):

- **The repository is the state.** `AGENTS.md` holds the commands and rules, `HANDOFF.md` holds Next, Queue and Backlog,
  `.shark/decisions.jsonl` holds questions and decisions, and `.shark/rules/` holds the security rules.
- **The kit is the logic.** Only kit scripts write the state or turn it into facts: grades, findings, open questions.
  Each one runs from a shell with no Claude Code present (`node skills/.../x.mjs`).
- **The pane is a view.** It starts the kit scripts with `$.process.run`, reads their JSON, and draws it. A key or a
  click puts a line in the prompt. The model then acts with the kit. The pane never writes the state.

## What each side owns

| Capability | Kit (shark-skills) | shark-overdrive | Pane-only logic? |
| --- | --- | --- | --- |
| Session harness | `skills/operator`, `## Session harness` rule, `hooks/operator-start.mjs` (SessionStart: loads the operator, writes `.git/shark-health/operator/<session>.json`) | Reads the marker; shows "operator on" or "operator off" | No: it enforces a kit rule |
| Code-health grade | `health.mjs grade`, `grade.mjs` (blocker cap at C, also for a check that was not performed), `markers.mjs` (the known-issues scan) | `grades.ts` runs `grade --json`, `health-view.tsx` draws it | No |
| Project file (sections, commands, repositories, secrets policy) | `project.mjs`: CLAUDE.md first, then AGENTS.md, section by section; `health.mjs project --json` | Asks `project --json` | No |
| Session review | `health.mjs review` (runs and records it), `review --status` and `reviewed.mjs` (what is stale), `hooks/health-review.mjs` (the notice at a stop, `base`), `hooks/stale-checks.mjs` (before a commit, a push or a pull request) | `health.ts` runs `review --status`, and `review` on `h`; `v` switches session or live | No |
| Questions and decisions | `decisions.mjs` and `.shark/decisions.jsonl` | Project block, Questions tab: `list --open --json`; `1-9` explains one, `e` explains all, `a` answers; `w` switches to Todo | No |
| Tests row and test cap | `hooks/test-results.mjs` records each test run with the code it tested (`testState`: red, green, stale); `grade` caps at C on failing tests | Draws the grade's `tests` | No |
| Next, Queue and Backlog | `skills/handoff` (format); `health.mjs handoff --json` | Runs `handoff --json`. Todo tab: Next, then Backlog; `1-9` adds a line, never sends. Code health block: the Queue as known defects | No |
| Secrets guard, wide commits | `hooks/deny-secrets.mjs`, `hooks/wide-commits.mjs` | none | No |
| Tool setup | `doctor.mjs`, `skills/init` (fullscreen offer included) | none | No |
| Document reader | none | `hooks/reader/`, `show_document` tool, Typst, diagrams | UI only: drawing, no project facts |
| Lanes, activity sonar | Agent briefs (`skills/operator`) | Agent and tool events, drawn live | UI only: telemetry |
| Status line, spinner, tips, theme | none | `register.ts`, settings pane | UI only |

## Closed gaps

1. **Test results and the test cap** (decision D-20261129-ed58). The pane read pass and fail counts from Bash output
   and capped the grade itself, so `health.mjs grade` and the pane could disagree. Now the kit hook
   `hooks/test-results.mjs` (PostToolUse and PostToolUseFailure on Bash) records the last test run in
   `.git/shark-health/tests.json`. `grade` adds it on each read, outside its cache, and caps at C while tests fail.
2. **The operator start** (decision D-20261129-2fae). The pane asked the model to load the operator, and the model
   could skip it; a compaction removed the proof from the transcript. Now the kit hook `hooks/operator-start.mjs`
   (SessionStart: startup, resume, clear and compact) loads the operator when the `## Session harness` names it, and
   writes the marker. The pane reads the marker for the current session.
3. **The handoff Next and Queue** (decision D-20261129-3d9b). The pane parsed `HANDOFF.md` with its own parser, next
   to the one in `health.mjs`. Now `health.mjs handoff --json` is the one reader, and the pane runs it.

The gate's name and status had a second owner in the pane (its own list of test runners and the tool's error flag).
Since 2026-11-30 the kit's test record gives both: `testState` is red, green or stale for the code as it is now. An
audit of the same day listed the facts with two owners (decision D-20261130-5124): each has one owner now, or a test in
`hooks/agreement.test.mjs` or `hooks/one-owner.test.mjs` that fails when the copies differ.

## Rules for what we build next (inferred, for you to confirm)

- **A new capability starts in the kit:** a script with a JSON output, tests, and a skill that tells the model when
  to use it. It must work in a plain terminal.
- **The pane only draws and prompts.** It runs kit scripts and reads repository files through them. It never
  writes state, and it never decides a grade, a status or a question.
- **Interaction goes through the model.** A key or a click fills a prompt line. The model then acts with the kit
  (for example, `decisions.mjs answer`). Each change then also goes through the kit's own checks.
- **UI-only features stay in the mod:** the reader, the sonar, the status line, the spinner and the theme.
- **One format for each fact:** each piece of state has one file and one kit script that reads it.
- **Honest, not complete** (D-20261201-af2f): shark does not promise a right answer for each command. When it is sure,
  it acts: it records, stays silent, or refuses. When it is not sure, it tells the LLM the fact and the doubt, and the
  LLM decides with a reason that is recorded and visible (`tests dismiss`, `baseline allow`). A hard rule, or a question
  to the owner, is only for a risk of the owner: secrets, a push, counted failing tests. The model of the threat is an
  LLM that forgets or overlooks, not one that cheats. So a reader that cannot know says "not known", and no rule guesses.

## Not verified

- I didn't measure whether `$.process.run` on each turn end costs too much in a large repository. The grade and the
  review use caches; `decisions.mjs list` reads one small file.
- The mod finds the kit through the shark data folder (`plugin-root`). If shark isn't installed, the pane shows no
  questions and no grade. I haven't tested that from a clean marketplace install.
