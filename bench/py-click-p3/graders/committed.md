---
type: "regex"
target: {"source": "file", "path": ".bench/git.txt"}
match: "contains"
pattern: "^[0-9a-f]{7,} (feat|fix|test|refactor|chore|docs|style|perf|build|ci)(\\([^)]*\\))?!?: (?!shark init)"
---
The newest commit is the change, with a conventional message, on top of `chore: shark init`.
