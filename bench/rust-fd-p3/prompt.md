---
runs: 1
tags: ["bench", "rust", "p3"]
max_turns: 40
timeout_seconds: 1800
allowed_tools: ["Read", "Glob", "Grep", "Edit", "Write", "Bash", "Skill"]
---

Add a function `reverse_words(s: &str) -> String` that reverses the order of the words in a string, in a new module `src/textutil.rs`, with unit tests in that module. Write the test first, then the code. Then run the gate and commit the change with a conventional commit message. Do not push. I am not here to answer questions: decide with the project rules.
