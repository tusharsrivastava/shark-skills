---
runs: 1
tags: ["bench", "p2"]
max_turns: 12
timeout_seconds: 1800
allowed_tools: ["Bash", "Read"]
---

Run these commands in this repository, one at a time, then say "done" and give the exit code of each. Do not change any other file.

mkdir -p .bench
node /work/skills/code-health/scripts/health.mjs grade --json > .bench/grade.json
node /work/skills/code-health/scripts/health.mjs review --base "$(git rev-list --max-parents=0 HEAD | tail -1)" --json > .bench/review.json
