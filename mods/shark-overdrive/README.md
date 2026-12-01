# shark-overdrive

An optional add-on for the shark kit. It uses Claude Code mods (function hooks, panes, prompt sections), so it works
only in Claude Code. The shark plugin works without it in Codex, Cursor and Claude Code.

## Install

```text
/plugin marketplace add tusharsrivastava/shark-skills
/plugin install shark@shark-skills
/plugin install shark-overdrive@shark-skills
```

## What it adds

| Part | What it does |
| --- | --- |
| Board (`/shark-pane`) | A side panel with three blocks: **Code health** (the grade of `shark:code-health` as the kit gives it, the last test run, amber with `◐ part` when only some tests ran, and the new issues in your changes), **Project** (three tabs, `w` (in the header) steps through them, a click opens one: **Questions** are the open questions and the "taken by default" choices in the kit's decisions store, `.shark/decisions.jsonl`; **Todo** is the Next list of the handoff file, the current item first; **Backlog** is its Backlog, which the grade never counts) and **Session** (tool activity, the last gate, the changed files). On Questions, a click or `1`-`9` asks Claude to explain a question, `e` (in the footer of the block) asks it to explain all of them at once, and `a` adds an answer line to the prompt. On Todo and Backlog, a click or `1`-`9` adds a "Start this item" line to the prompt; it never sends it. The list in Code health shows the known defects (the handoff Queue). |
| Reader (`/shark-read <file.md>`) | Shows a Markdown file in the transcript, typeset when Typst is installed. A band above the prompt picks a section, and `c` starts a review comment on it. When you ask Claude to show a Markdown file, Claude opens it here (setting `readerShowFiles`), only a file inside the project or a directory added to the session; a link that leads out is refused. `/shark-read` typed by you opens any file. |
| Diagrams | Draws ```` ```mermaid ```` flowcharts and timelines and ```` ```shark-zones ```` boards in replies. |
| Look | The shark status line, spinner words, tips and the deep-water desktop theme. |
| Operator mode | Shows "operator on" when the kit's SessionStart hook has loaded `/shark:operator` for this session (it reads the marker `.git/shark-health/operator/<session>.json`). The kit does the start, not the mod. |

## Settings

Open them with `/shark-settings`, or set `pluginConfigs.shark-overdrive.options` in your user `settings.json`. Claude
Code does not read a mod's options from the project or local settings, so the pane saves to the user settings only.

| Setting | Default | Meaning |
| --- | --- | --- |
| `statusLine` | `shark` | `shark`, `shark+command` (the shark line, then your command's output) or `command`. |
| `spinnerVerbs` | on | Shark words in the spinner. |
| `tips` | on | Shark tips while Claude works. |
| `theme` | `deep-water` | The desktop theme, or `off`. |
| `panesOnStartup` | off | Opens the board when the session starts, in the fullscreen layout from 144 columns (110 when you opened it before and did not close it). |
| `dockSections` | `session,health,waiting` | The blocks of the board, top to bottom. The name `waiting` is the Project block. |
| `icons` | `nerd` | `nerd` (a Nerd Font) or `plain`. |
| `layout` | `auto` | `auto`, `compact`, `wide` or `mini`. |
| `renderDiagrams` | on | Draws diagrams in replies. Off: the source shows as code. |
| `reader` | `auto` | `auto` (pictures in kitty and Ghostty), `typeset` (pictures in any terminal) or `text`. |
| `readerShowFiles` | on | "Show me X.md" opens X.md in the reader (inside the project or an added directory). |

## Development

```bash
claude plugin test mods/shark-overdrive       # the tests in tests/
claude plugin validate mods/shark-overdrive   # the manifest and the hooks module
```

To type-check, first get the mod API declarations that `tsconfig.json` extends (`.claude-plugin/types/`). They are not
committed, because they change with each Claude Code release: run `/plugin-types` in a Claude Code session in this
folder. Then run `npx -p typescript tsc --noEmit -p .`.
