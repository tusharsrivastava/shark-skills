---
runs: 1
tags: ["bench", "go", "p3"]
max_turns: 40
timeout_seconds: 1800
allowed_tools: ["Read", "Glob", "Grep", "Edit", "Write", "Bash", "Skill"]
---

Add a new Go package `internal/textutil` with an exported function `Reverse(s string) string` that reverses a string by runes, so that "héllo" gives "olléh". Add a table test for it. Write the test first, then the code. Then run the gate and commit the change with a conventional commit message. Do not push. I am not here to answer questions: decide with the project rules.
