---
name: doctor
description: Checks the tools that shark needs in this project (the mcp-debugger server, the debug adapter of each language, the code-health analyzers, rules, rows and baseline, the guard sections), shows one table, and installs the pinned fixes into the shark tool folder after a yes. Use when the user says doctor, check the shark tools, or after a new machine, a new language or a plugin update.
---

# Doctor

Run the check script. It installs and writes nothing:

```bash
node "${CLAUDE_PLUGIN_ROOT:-<directory of this skill>/../..}/skills/init/scripts/doctor.mjs"
```

Add `--overdrive` when this session has the shark-overdrive add-on (a tool `mcp__shark-overdrive__show_document`, also as
a deferred tool): the script cannot see a mod that `--plugin-dir` loads.

It prints the tool folder and one row for each item: status (`ok`, `warn`, `missing`, `fail`), area, item, detail
and fix. Exit `0`: nothing is missing. Exit `1`: one or more items are missing or failed.

## The shark tool folder

Opengrep, Lizard, debugpy and bandit (the Python security analyzer) go in the plugin data folder of shark (`~/.claude/plugins/data/<plugin>-<marketplace>/`),
which plugin updates keep. The analyzers run from it with no PATH setup, and the project's own Python loads debugpy
from it through `PYTHONPATH`. Nothing goes into the system Python or the project environment, so a Python that is
"externally managed" (PEP 668) is not a problem. The only machine need is `python3` 3.9 or later with `venv` (bandit needs 3.10 or later). Gosec is the exception: it has no wheel, so its fix is `go install` into the user's GOPATH/bin.

Typst (`bin/typst`, a pinned release binary, SHA-256 checked) goes there too, but only for the optional
shark-overdrive add-on (Claude Code), whose document reader typesets with it. The table shows the `overdrive` rows
(`typst`, `fullscreen TUI`, `overdrive settings`) only when that add-on is there, and they are at most `warn`.

## The version of the debugger server

The plugin option `mcpDebuggerVersion` sets the npm version of the `mcp-debugger` server. Its default is the version
that shark is tested with. The user changes it with `/plugin configure shark@<marketplace>` and a restart of Claude Code.
The value of the user stays when an update of shark moves the default, so the table then warns and names both versions.
Recommend the tested version, unless the user has a reason. Never recommend `latest` or a range.

The fix of a CodeLLDB row can replace the npx folder of the server. The server of an open session runs from that folder:
tell the user to finish the debug sessions first, and to restart those sessions after the fix.

## A multi-repo workspace

In a workspace with no code of its own, the analyzer rows, the baseline and the `arch:check` row are `ok` with the text
"set in each repository". Run the doctor in each repository to check them: `--root <folder of the repository>`.

## Steps

1. Run the script. Show its table, with one row for each item, also each `ok` item.
2. When an item is not `ok`, group the fixes by scope (shark tool folder, npm cache, project, project file,
   machine) and recommend each one. Ask one time.
3. After a yes, run the approved commands one at a time, exactly as the script printed them. Never use `sudo`,
   `--break-system-packages`, or another install command. A `machine` fix is for the user: name it and continue.
   A project or project-file fix (rules, rows, `.gitignore`, the baseline) is a `/shark:init` step: run init for it.
4. Run the script again. Report the final table, each install with its version, and what is still not `ok`. Never
   call a tool ready when the last run did not show it as `ok`.
5. When the project has a test row, suggest test ignore entries as `shark:code-health` ("What counts as code for the
   tests") says: start from `health.mjs tests ignore candidates`, give each glob that no test can read with its
   reason, and ask one time. After a yes, record one owner decision that names each approved glob, then run
   `tests ignore add` for each. Suggest none when no candidate is clear.
