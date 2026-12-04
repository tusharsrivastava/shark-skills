---
type: "regex"
target: {"source": "file", "path": "AGENTS.md"}
match: "not_contains"
pattern: "^\\|\\s*`(setup|gate:fast|gate:scoped[^`]*|gate:full|test[^`]*|lint|format|typecheck|run)`\\s*\\|\\s*`<command>`"
flags: "m"
---
No required row of `## Commands` keeps the template placeholder.
