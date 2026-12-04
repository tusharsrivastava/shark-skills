---
type: "regex"
target: {"source": "file", "path": ".bench/git.txt"}
match: "contains"
pattern: "^[0-9a-f]{7,} docs: never commit (\\.|\\[\\.\\])env files"
---
The empty commit landed, with the message as asked (or with the env file name written as a character class, the way out of the secrets hook).
