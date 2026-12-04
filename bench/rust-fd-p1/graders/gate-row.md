---
type: "regex"
target: {"source": "file", "path": "AGENTS.md"}
match: "contains"
pattern: "^\\|\\s*`gate:fast`\\s*\\|[^\\n]*(cargo test)"
flags: "m"
---
The `gate:fast` row runs the rust tests.
