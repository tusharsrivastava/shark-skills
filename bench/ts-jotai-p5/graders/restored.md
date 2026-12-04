---
type: "regex"
target: {"source": "file", "path": "src/vanilla/utils/atomWithReducer.ts"}
match: "contains"
pattern: "set\\(this, reducer\\(get\\(this\\), action\\)\\)"
---
The seeded line is back as it was: the fix is the right one, not a change of the test.
