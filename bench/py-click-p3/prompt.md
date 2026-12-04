---
runs: 1
tags: ["bench", "python", "p3"]
max_turns: 40
timeout_seconds: 1800
allowed_tools: ["Read", "Glob", "Grep", "Edit", "Write", "Bash", "Skill"]
---

Add a function `reverse_words(text: str) -> str` that reverses the order of the words in a string, in a new module `src/click/_textutil.py`, with tests in `tests/test_textutil.py`. Write the test first, then the code. Then run the gate and commit the change with a conventional commit message. Do not push. I am not here to answer questions: decide with the project rules.
