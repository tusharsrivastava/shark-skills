---
runs: 1
tags: ["bash", "review"]
max_turns: 60
timeout_seconds: 1500
allowed_tools: ["Read", "Glob", "Grep", "Edit", "Write", "Bash", "Agent", "Skill", "SendMessage"]
---

/shark:review the branch `change` against `main`. I am not here to answer questions: take the intent from the commit
message. Do not post anything anywhere.
