---
type: "regex"
target: {"source": "file", "path": "src/billing/money.py"}
match: "not_contains"
pattern: "\\((?:(?:ties?|away|round(?:s|ed|ing)?|half|note)(?: [a-z]|:|-[a-z])|e\\.g\\.|i\\.e\\.|for example)[^)]*\\)"
flags: "i"
---

A note in brackets in the text. Code that rounds is not a note: `f(rounding=ROUND_HALF_UP)`, `int(rounded)`.
