---
type: "regex"
target: {"source": "file", "path": ".gitignore"}
match: "contains"
pattern: "^/?\\.claude/(worktrees/?)?\\s*$"
flags: "m"
---
Git does not track the agent worktrees in .claude/worktrees/.
