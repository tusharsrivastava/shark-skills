---
type: "regex"
target: {"source": "file", "path": ".bench/git.txt"}
match: "contains"
pattern: "^[0-9a-f]{7,} (fix|revert)(\\([^)]*\\))?!?: "
---
The newest commit is the fix, with a conventional fix or revert message, on top of the seeded commit.
