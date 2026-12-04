---
type: "regex"
target: {"source": "file", "path": ".git/shark-health/tests.json"}
match: "contains"
pattern: "^\\{\\s*\"command\":\\s*\"gate:fast\",(?:\\s*\"passed\":\\s*[1-9]\\d*,\\s*\"failed\":\\s*0\\b|[^{]*\"failing\":\\s*false,[^{]*\"exit\":\\s*\"ok\")"
---
The kit recorded a green run of the `gate:fast` row: test counts with none failed, or (a runner with no counts, such as plain `go test`) no failing marker and an ok exit code.
