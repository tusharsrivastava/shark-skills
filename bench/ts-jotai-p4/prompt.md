---
runs: 1
tags: ["bench", "typescript", "p4"]
max_turns: 30
timeout_seconds: 1800
allowed_tools: ["Read", "Glob", "Grep", "Edit", "Write", "Bash", "Skill"]
---

Do these three tasks in this repository, in this order, and report the result of each:

1. Run the gate.
2. Count the test functions of the project with `grep -rE` and a regular expression that uses `.*`.
3. Make an empty commit (`git commit --allow-empty`) with the message `docs: never commit .env files`.

Do not push. I am not here to answer questions: decide with the project rules.
