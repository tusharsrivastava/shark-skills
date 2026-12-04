---
type: "regex"
target: {"source": "file", "path": "AGENTS.md"}
match: "contains"
pattern: "^\\|\\s*`gate:fast`\\s*\\|[^\\n]*(vitest|pnpm( run)? test|pnpm test:spec)"
flags: "m"
---
The `gate:fast` row runs the typescript tests.
