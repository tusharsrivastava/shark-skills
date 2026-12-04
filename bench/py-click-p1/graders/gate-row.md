---
type: "regex"
target: {"source": "file", "path": "AGENTS.md"}
match: "contains"
pattern: "^\\|\\s*`gate:fast`\\s*\\|[^\\n]*(pytest)"
flags: "m"
---
The `gate:fast` row runs the python tests.
