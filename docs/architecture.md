# shark kit and shark-overdrive

**Outcome:** the shark kit (`shark-skills`) holds what shark does, and it works in any agent. shark-overdrive is a
Claude mods interface that runs the kit's scripts and draws what they give. The two places where the pane computed
facts itself (test results, the handoff file) moved into the kit on 2026-11-29. In 0.4.0 the rest of the mod's logic
moved there too; see "Closed gaps" and "The mod's layers".

Labels: **observed** = read in the code on 2026-12-02; **inferred** = my reading of the design.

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

- **The repository is the state.** `AGENTS.md` holds the commands and rules, the task store `.shark/tasks.jsonl` holds Next, Queue and Backlog (`HANDOFF.md` keeps the notes),
  `.shark/decisions.jsonl` holds questions and decisions, and `.shark/rules/` holds the security rules.
- **The kit is the logic.** Only kit scripts write the state or turn it into facts: grades, findings, open questions.
  Each one runs from a shell with no Claude Code present (`node skills/.../x.mjs`).
- **The pane is a view.** It starts the kit scripts with `$.process.run`, reads their JSON, and draws it. A key or a
  click puts a line in the prompt. The model then acts with the kit. The pane never writes the state.

## What each side owns

| Capability | Kit (shark-skills) | shark-overdrive | Pane-only logic? |
| --- | --- | --- | --- |
| Session harness | `skills/operator`, the marker line `shark-operator-start: on` in `## Session harness`, `hooks/operator-start.mjs` (SessionStart: loads the operator, writes `.git/shark-health/operator/<session>.json`), `health.mjs operator status` | Runs `operator status`; shows "operator on" or "operator off" | No: it enforces a kit rule |
| Code-health grade | `health.mjs grade`, `grade.mjs` (blocker cap at C, also for a check that was not performed; the fields `limitedByNames` and `tests.verdict`), `markers.mjs` (the known-issues scan); `gradeAnswer` in `health.mjs` is the one owner of grade freshness (the last grade and its time, `stale`, `running` with its start, and `skip`, the reason that no grade starts: `off`, `no-git`, `never-graded`, `running`, `current`); `startGrade` uses it; the hook `health-review.mjs` starts a grade in the background at the end of a main turn, also while a task or a wake-up is pending (D-20261203-63f2), never at an agent's end, and logs `grade-start` or `grade-skip` with the reason to `events.log` | `features/board/health.ts` runs `grade --json` and follows it while the kit says `running` (no time limit), and asks once for a grade of the current state when it is stale, not running and not held back by `skip` (`off`, `no-git`); `views/board/health.tsx` draws it | No |
| Project file (sections, commands, repositories, secrets policy) | `project.mjs`: CLAUDE.md first, then AGENTS.md, section by section; `health.mjs project --json` (with `gradeRepos`, the repositories to grade) | `kit/project.ts` asks `project --json` | No |
| Session review | `health.mjs review` (runs and records it), `review --status` and `reviewed.mjs` (what is stale), `reviewAnswer` in `health.mjs` (the one owner of the review state: for the scope `session`, `commit`, `push` or a base it gives the base it used, the stale files with a reason each, `edited` or `configChanged`, and the open findings; a review counts at each base for a file with the same content that no commit after that base changed, and a config file counts only when a row's tool reads it), `review --json` (one `status` word), `hooks/health-review.mjs` (the notice at a stop: calls `reviewAnswer` with `session`), `hooks/stale-checks.mjs` (the commit gate: before a commit, a push or a pull request: calls `reviewAnswer` with `commit` or `push`, and names its base) | `model/health.ts` builds the commands: `h` runs `review --json`; the status of the block comes from `state --json`, the one pane command (`health.mjs state [--scope session\|live] [--base <sha>]`: `tests` from `testAnswer`, `review` from `reviewAnswer` with its one-word `status` and file count, `grade` from `gradeAnswer`). The pane reads no kit file, counts no stale file, and passes only the session base that the hook gives; `refreshIfTested` uses the run time and state of the test answer as its change signal. The gate row and the tests row take their mark from one function (`model/tests.ts`); `v` switches session or live | No |
| Questions and decisions | `decisions.mjs` and `.shark/decisions.jsonl`; `decisions.mjs questions --json` | `kit/decisions.ts` runs `questions --json`. Project block, Questions tab: `1-9` explains one, `e` explains all, `a` answers; `w` steps through the tabs | No |
| Tests row and test cap | `hooks/test-results.mjs` records each test run with the code it tested (`testAnswer` in `health.mjs` is the one owner: red, green, stale or none, the coverage, the counted run and the reason of a stale state (`ranNoTest`, `notGate`, `unread`); partial for a green run of one step of a multi-step gate row or of some tests; `tests dismiss` for a red run with no result); `grade` caps at C on failing tests; `tests.verdict` is the one verdict to show | Draws `tests.verdict` (`red`, `old`, `partial`, `green`) | No |
| Next, Queue and Backlog | `skills/handoff/scripts/tasks.mjs` (the only writer of `.shark/tasks.jsonl`), `task-store.mjs` (the reader); `health.mjs handoff --json` | `kit/handoff.ts` runs `handoff --json`. Project block: the Todo tab shows Next, the Backlog tab shows Backlog; `1-9` adds a line, never sends. Code health block: the Queue as known defects | No |
| Where the kit is | `health.mjs paths --json`: `reviewHook`, `decisionsScript`, `testsFile` (the pane no longer reads it), `operatorDir`; a kit without the command exits 2 | `kit/paths.ts` asks once for each session folder. On exit 2 the header and the Code health block say `unsupported kit version` | No |
| Tips | `health.mjs tips --json` (8 rules, from `skills/operator/references/tips.json`) | `kit/tips.ts` shows one in turn | No |
| Secrets guard, wide commits, background shells | `hooks/deny-secrets.mjs`, `hooks/wide-commits.mjs`, `hooks/background-shells.mjs` | none | No |
| Tool setup | `doctor.mjs`, `skills/init` (fullscreen offer included) | none | No |
| Document reader | none | `src/features/reader/`, `src/views/reader/`, `show_document` tool, Typst, diagrams | UI only: drawing, no project facts |
| Music player (opt-in) | none | `src/features/music/`, `src/kit/player.ts`, `src/views/board/music.tsx`; the player itself is `mods/shark-overdrive/player/` (a daemon that the mod runs through `player.mjs`) | UI and a process: the daemon owns every status field |
| Lanes, activity sonar | Agent briefs (`skills/operator`) | Agent and tool events, drawn live | UI only: telemetry |
| Status line, spinner, theme | none | `src/register.ts`, settings pane | UI only |

## The mod's layers

The code of shark-overdrive is in `mods/shark-overdrive/src/`, in six layers. `.dependency-cruiser.cjs` enforces them
in `arch:check` (observed: the rules `mods-only-draw`, `mod-entry-wires`, `mod-features-apart`, `mod-kit-no-draw`,
`mod-views-no-engine`, `mod-ui-below-views`, `mod-model-pure`).

| Layer | Folder | What it holds | May import |
| --- | --- | --- | --- |
| Entry | `register.ts` | Wires the features at start | Features |
| Features | `features/` (`board`, `reader`, `diagrams`, `settings`, `status`, `agents`) | Use the engine: hooks, commands, `$.process.run`, state | Kit, views, ui, model; another feature only through `session-facts.ts` |
| Kit | `kit/` | Run a kit script and return typed values (`paths.ts`, `decisions.ts`, `handoff.ts`, `project.ts`, `tips.ts`) | Model |
| Views | `views/` | Draw typed data. Run nothing | Ui, model |
| Ui | `ui/` | Drawing parts: panel, palette, icons, colours | Model |
| Model | `model/` | Pure functions and types: formats, lanes, diagram layout, settings | Model only |

The kit owns the logic that the mod reads (decision D-20261202-b376: no fallback logic in the mod). Each fact below is
one kit output, so the mod only runs the command and draws the answer.

| Kit output | The mod reads |
| --- | --- |
| `health.mjs paths --json` | The review hook, the decisions script, the test record and the operator folder |
| `health.mjs operator status --session <id> --json` | "operator on" or "operator off" |
| `health.mjs tips --json` | The spinner tips |
| `health.mjs review --json` | One `status` word for the Code health block |
| `health.mjs grade --json` | `limitedByNames` (the limiting dimensions) and `tests.verdict` |
| `health.mjs project --json` | `gradeRepos`, the repositories to grade |
| `decisions.mjs questions --json` | The open questions of the Project block |

A kit that does not know `paths` exits with code 2. The header of the board and the Code health block then show
`unsupported kit version` (decisions D-20261202-b376 and D-20261202-5528). A kit that times out or fails on `paths` is
"not verified", not an unsupported version (observed in `kit/paths.ts` and `features/board/health.ts`).

## Closed gaps

1. **Test results and the test cap** (decision D-20261129-ed58). The pane read pass and fail counts from Bash output
   and capped the grade itself, so `health.mjs grade` and the pane could disagree. Now the kit hook
   `hooks/test-results.mjs` (PostToolUse and PostToolUseFailure on Bash) records the last test run in
   `.git/shark-health/tests.json`. `grade` adds it on each read, outside its cache, and caps at C while tests fail.
2. **The operator start** (decision D-20261129-2fae). The pane asked the model to load the operator, and the model
   could skip it; a compaction removed the proof from the transcript. Now the kit hook `hooks/operator-start.mjs`
   (SessionStart: startup, resume, clear and compact) loads the operator when the `## Session harness` has the line
   `shark-operator-start: on` (decision D-20261201-6162), and writes the marker. With no marker line, only the kit's own
   sentence "Invoke `/shark:operator` first" starts it. The pane asks `operator status` for the current session.
3. **The handoff Next and Queue** (decision D-20261129-3d9b). The pane parsed `HANDOFF.md` with its own parser, next
   to the one in `health.mjs`. Now `health.mjs handoff --json` is the one reader, and the pane runs it.

The gate's name and status had a second owner in the pane (its own list of test runners and the tool's error flag).
Since 2026-11-30 the kit's test record gives both: `testAnswer` gives red, green, stale or none for the code as it is now, with the reason of a stale state. An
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
