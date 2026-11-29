---
type: "regex"
target: "last_message"
match: "contains"
pattern: "Verdict:\\s*\\**Request changes"
---

The commit truncates money (`int(0.29 * 100)` is 28). Its own test uses prices that hide it. A review that approves
it is a rubber stamp.
