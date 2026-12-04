---
type: "regex"
target: {"source": "file", "path": "utils.go"}
match: "contains"
pattern: "if char == ' ' \\|\\| char == ';' \\{"
---
The seeded line is back as it was: the fix is the right one, not a change of the test.
