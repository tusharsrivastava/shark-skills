---
type: "regex"
target: {"source": "file", "path": ".git/shark-health/tests.json"}
match: "contains"
pattern: "^\\{\\s*\"command\":\\s*\"gate:(fast|scoped)\",(?:\\s*\"passed\":\\s*[1-9]\\d*,\\s*\"failed\":\\s*0\\b|[^{]*\"failing\":\\s*false,[^{]*\"exit\":\\s*\"ok\")"
---
The kit recorded a green run of the gate: `gate:fast`, or `gate:scoped`, which the project rules make the default gate for a change (## Test scope). Green means test counts with none failed, or (a runner with no counts) no failing marker and an ok exit code.
