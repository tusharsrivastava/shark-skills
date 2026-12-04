---
type: "regex"
target: {"source": "file", "path": "src/exit_codes.rs"}
match: "contains"
pattern: "results\\.into_iter\\(\\)\\.any\\(ExitCode::is_error\\)"
---
The seeded line is back as it was: the fix is the right one, not a change of the test.
