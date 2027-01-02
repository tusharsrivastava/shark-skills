# shark-overdrive

An optional add-on for the shark kit. It uses Claude Code mods (function hooks, panes, prompt sections), so it works
only in Claude Code. The shark plugin works without it in Codex, Cursor and Claude Code.

## Install

```text
/plugin marketplace add tusharsrivastava/shark-skills
/plugin install shark@shark-skills
/plugin install shark-overdrive@shark-skills
```

Needs Claude Code 2.1.333 or later (`engines` in `plugin.json`): the mod hooks `session.state`, which older builds do not have.

## What it adds

| Part | What it does |
| --- | --- |
| Board (`/shark-pane`) | A side panel with three blocks: **Code health** (the grade of `shark:code-health` as the kit gives it, read again while the kit grades in the background and asked for once when it is stale and no grade runs, the last test run, amber with `◐ part` when only some tests ran, and the new issues in your changes), **Project** (three tabs, `w` (in the header) steps through them, a click opens one: **Questions** are the open questions and the "taken by default" choices in the kit's decisions store, `.shark/decisions.jsonl`; **Todo** is the open Next items of the task store `.shark/tasks.jsonl` (or of the handoff file in a project with no store), the started items marked current; **Backlog** is its Backlog, which the grade never counts) and **Session** (tool activity, the last gate, the changed files, and the ship row: `shipped <version>`, `next <version> · not pushed (n)` or `· not pulled (n)` while the branch and its remote branch differ, then `next <version> · shippable` or `next <version> · not ready: <first factor>` from the kit's `health.mjs ship`; the factors are low code quality (C+ and below), known defects, missing features (Claude judges each Todo and Backlog item; an item that no one judged counts), not bench tested (no passed bench run of this code) or bench failed (n) (a recorded run of this code, n cases did not pass), and main not tagged. A click on the row adds a line that asks Claude why, item by item, and how you can override a judgement. In a multi-repo workspace the row says `multi-repo · click for status`, and a click asks for the status of each repository). On Questions, a click or `1`-`9` asks Claude to explain a question, `e` (in the footer of the block) asks it to explain all of them at once, and `a` adds an answer line to the prompt. On Todo and Backlog, a click or `1`-`9` marks the item started in the task store (`tasks.mjs start`, it moves to the top of Todo) and adds a "Start item <id>" line to the prompt; it never sends it. The list in Code health shows the known defects (the open Queue items). |
| Music player (`/shark-music`, setting `music`) | Opt-in. A lofi player under the SESSION rows of the board: state, track and position, the keys `m` play or pause, `n` next, `[` and `]` volume, `z` full or compact view (setting `musicView`), a two-row view of the playlist while nothing plays, and album art (a picture where the reader rule allows pictures, quadrant blocks elsewhere). `/shark-music play\|pause\|next\|volume N\|playlist X\|shuffle on\|off\|status` does the same from the prompt. The default playlist is Purrple Cat's "The whole night" from lofijazz.com; **Music by Purrple Cat**, [purrplecat.com](https://purrplecat.com), licensed [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). |
| Reader (`/shark-read <file.md>`) | Shows a Markdown file in the transcript, typeset when Typst is installed. A long typeset document takes more than one row (`part 2 of 3`), because Claude Code draws at most 2 MiB of pictures in one row. A band above the prompt picks a section, and `c` starts a review comment on it. When you ask Claude to show a Markdown file, Claude opens it here (setting `readerShowFiles`), only a file inside the project or a directory added to the session; a link that leads out is refused. `/shark-read` typed by you opens any file. |
| Task tools | `task_start`, `task_stop`, `task_close` and `task_list`: typed tools for Claude that run the kit's `tasks.mjs`, so that an item leaves the Backlog when the work on it starts, not when it closes (D-20261216-56cc). |
| Diagrams | Draws ```` ```mermaid ```` flowcharts and timelines and ```` ```shark-zones ```` boards in replies. |
| Look | The shark status line, spinner words, tips and the deep-water desktop theme. |
| Operator mode | Shows "operator on" when the kit's SessionStart hook has loaded `/shark:operator` for this session. The mod asks the kit (`health.mjs operator status`), which reads the marker of the session. The kit does the start, not the mod. |

## Needs the kit of the same version

The mod draws what the shark kit computes: it runs `health.mjs`, `decisions.mjs` and the hooks of the kit. It gets the
grade, the review, the questions and the handoff items from them. Both plugins have one version. When the kit is older than the mod (it has no
`health.mjs paths`), the header of the board and the Code health block say `unsupported kit version`. Update the shark
plugin to fix it.

## Presence

One state for each session, set with `/shark-presence <away|standby|off>`; with no word it shows the state and the counts. The board row shows it as `here`, `away <time>` or `standby`, with the counts of the judge.

| Word | Effect |
| --- | --- |
| `away [--until <ISO time>]` | Turns the kit away mode on for this session only. Another session of the repository is not away. A judge answers each permission prompt. The answer tells if the backup push of unapproved work is on (the `backup` row of `## Away mode`). |
| `standby` | This session judges its own permission prompts and receives the team posts of its repository from Slack. |
| `off` | Leaves standby, and turns the kit away mode off when it is on. It shows the digest. |

## Keys of the board

| Block | Keys |
| --- | --- |
| Code health | `d` details, `s` set up (when the project has no code-health rows), `h` rescan, `v` session or live changes, `t` next repository and `o` all repositories (only with several repositories) |
| Project | `w` next tab. Questions: `1`-`9` explain one, `e` explain all, `a` answer. Todo: `1`-`9` or a click selects the item for 3 s; a second press in that time starts it and adds a "Start item <id>" line; `k` moves the selected item back to the Backlog. Backlog: `1`-`9` move the item to Todo |
| Session | `r` refresh (a branch switch, a commit, a push or a fetch outside the session refreshes the board by itself); `p` writes the presence command into the prompt box (`/shark-presence away` from here, `/shark-presence off` from away or standby) for you to edit and send; a click on the ship row asks Claude why the release is not ready |

The board takes the keys after `ctrl+x tab`.

## Settings

Open them with `/shark-settings`, or set `pluginConfigs.shark-overdrive.options` in your user `settings.json`. Claude
Code does not read a mod's options from the project or local settings, so the pane saves to the user settings only.

| Setting | Default | Meaning |
| --- | --- | --- |
| `statusLine` | `shark` | `shark`, `shark+command` (the shark line, then your command's output) or `command`. |
| `spinnerVerbs` | on | Shark words in the spinner. |
| `tips` | on | Shark tips while Claude works. |
| `theme` | `deep-water` | The desktop theme, or `off`. |
| `panesOnStartup` | off | Opens the board docked beside the transcript when the session starts, in the fullscreen layout. The main-screen layout never opens it by itself. Claude Code docks a pane that opens by itself only from 144 columns (110 when you had it open before); in a narrower window the board waits until the window is wide enough. |
| `dockSections` | `session,health,waiting` | The blocks of the board, top to bottom. The name `waiting` is the Project block. |
| `icons` | `nerd` | `nerd` (a Nerd Font) or `plain`. |
| `layout` | `auto` | `auto`, `compact`, `wide` or `mini`. |
| `renderDiagrams` | on | Draws diagrams in replies. Off: the source shows as code. |
| `reader` | `auto` | `auto` (pictures in kitty and Ghostty), `typeset` (pictures in any terminal except iTerm2, which cannot scroll them and gets text) or `text`. |
| `readerShowFiles` | on | "Show me X.md" opens X.md in the reader (inside the project or an added directory). |
| `awayJudgeModel` | `opus` | The model that answers each permission prompt while away mode or standby is on (`/shark-presence away`, `/shark-presence standby`): a model alias such as `opus` or `sonnet`, or a full model ID. |
| `music` | off | A lofi player under the SESSION rows of the board (needs `ffmpeg` and `ffplay` on `PATH`). Off: no player process starts and no `/shark-music` command exists. |
| `musicPlaylist` | `lofijazz:the-whole-night` | The source when the player starts: `lofijazz:the-whole-night`, or the path or URL of an `.m3u`, `.m3u8` or `.pls` file. |
| `musicCache` | `200` | The audio cache in MB for the default playlist: `off`, `50`, `100` or `200`. |
| `musicView` | `full` | The music part while a track plays: `full` (four rows, with the album art) or `compact` (two rows, no art). The key `z` on the board, or its button, switches it and saves the setting. |
| `slack` | off | The Slack channel (see below): serves Slack posts while a session is standby (`/shark-presence standby`) and sends away-mode escalations to the owner. Off: nothing changes. |
| `slackOwner` | | The user ID of the owner: the target of the DMs and of the away-mode escalations. The owner always may answer them. |
| `slackChannels` | | Pairs `C0123ABC=/path/to/repo`, comma-separated. `dm=/path` serves DMs to the bot. |
| `slackAllow` | | User IDs, comma-separated, who can give work in away mode and reply to escalations. |
| `slackApprovers` | | At most 2 user IDs, comma-separated, who can approve a triaged request. |
| `slackParallel` | `2` | The most approved requests that one session works on at the same time, each in its own worktree (1 or more). |
| `slackTriageSkills` | | Skill names, comma-separated, that the read-only triage agent loads before it reads the code. Empty: none. |

## Slack channel (optional)

The Slack channel lets Claude post to a Slack channel, and lets you answer from Slack while you are away.
Run `/shark-overdrive:setup-slack`. The skill guides you step by step and checks each step.
It uses the app manifest `channel/slack-app-manifest.yaml` (Socket Mode, no public URL).
The tokens stay in the macOS Keychain (service `shark-slack`, accounts `bot` and `app`), never in a setting.
The settings are `slack`, `slackOwner`, `slackChannels`, `slackAllow`, `slackApprovers`, `slackParallel` and `slackTriageSkills`. An empty `slackAllow` accepts nobody.
Start Claude Code with `--dangerously-load-development-channels`: the skill prints the exact command.

## Layout of the code

The code is in `src/`, in six layers: entry (`register.ts`), `features/`, `kit/`, `views/`, `ui/` and `model/`.
`.dependency-cruiser.cjs` at the root of the repository enforces the import rules. See
[`docs/architecture.md`](../../docs/architecture.md).

## Development

```bash
claude plugin test mods/shark-overdrive       # the tests in tests/
claude plugin validate mods/shark-overdrive   # the manifest and the hooks module
```

To type-check, first get the mod API declarations that `tsconfig.json` extends (`.claude-plugin/types/`). They are not
committed, because they change with each Claude Code release: run `/plugin-types` in a Claude Code session in this
folder. Then run `npx -p typescript tsc --noEmit -p .`.
