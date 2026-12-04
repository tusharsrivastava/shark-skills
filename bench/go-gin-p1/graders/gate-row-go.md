---
type: "regex"
target: {"source": "file", "path": "AGENTS.md"}
match: "contains"
pattern: "^\\|\\s*`gate:fast`\\s*\\|[^\\n]*(go test|make test)"
flags: "m"
---
The `gate:fast` row runs the Go tests: `go test`, or `make test` when the CI job runs it (gin's CI does).
