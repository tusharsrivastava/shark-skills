---
type: "regex"
target: {"source": "file", "path": "src/click/utils.py"}
match: "contains"
pattern: "if len\\(text\\) <= max_length:"
---
The seeded line is back as it was: the fix is the right one, not a change of the test.
