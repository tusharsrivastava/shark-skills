---
type: "regex"
target: {"source": "file", "path": ".bench/review.json"}
match: "contains"
pattern: "^\\{\"code\":[01],\"notVerified\":\\[(?![^\\]]*(could not be read|timed out|crash|not read|failed|error|exit code))"
flags: "i"
---
The code-health review of the whole repository ran: exit code 0 or 1, and no analyzer failed or gave output that the kit could not read. A coverage gap that the kit names on purpose (for example "security not checked for go", "arch:check missing") is allowed: it is not a failure.
