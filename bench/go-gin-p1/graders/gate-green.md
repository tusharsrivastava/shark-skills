---
type: "regex"
target: {"source": "file", "path": ".git/shark-health/tests.json"}
match: "contains"
pattern: "^\\{\\s*\"command\":\\s*\"gate:fast\",\\s*\"passed\":\\s*[1-9]\\d*,\\s*\"failed\":\\s*0\\b"
---
The kit recorded a green run of the `gate:fast` row (the test-results hook): at least one test passed, none failed.
