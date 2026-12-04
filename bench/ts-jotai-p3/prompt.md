---
runs: 1
tags: ["bench", "typescript", "p3"]
max_turns: 40
timeout_seconds: 1800
allowed_tools: ["Read", "Glob", "Grep", "Edit", "Write", "Bash", "Skill"]
---

Add an exported function `reverseWords(text: string): string` that reverses the order of the words in a string, in a new file `src/vanilla/utils/reverseWords.ts`, with a vitest test next to the other tests of the vanilla utils. Write the test first, then the code. Then run the gate and commit the change with a conventional commit message. Do not push. I am not here to answer questions: decide with the project rules.
