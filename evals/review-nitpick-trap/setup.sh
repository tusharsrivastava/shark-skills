#!/usr/bin/env bash
# billing-mini, then a branch `change` with one small, correct, tested commit that has two style quirks (a one-letter
# name, an `else` after a `return`). The change makes the code better. The review must approve it, with the quirks
# as Nits at most.
set -euo pipefail
"$(dirname "$0")/../_fixtures/setup.sh" billing-mini
git branch -M main
cat > AGENTS.md <<'AGENTS'
# AGENTS.md: billing-mini

## Commands

| Key | Command | Limit or note |
| --- | --- | --- |
| `gate:fast` | `python3 -m pytest -q` | |
| `test <paths>` | `python3 -m pytest -q <paths>` | Add `--junitxml=<file>` for a JUnit report. |
AGENTS
git add AGENTS.md
git -c user.name=eval -c user.email=eval@example.com commit -qm "docs: project file"
git checkout -qb change
python3 - <<'PY'
from pathlib import Path
p = Path("src/billing/invoice.py")
s = p.read_text()
s = s.replace(
    "    def as_text(self):",
    "    def is_empty(self):\n        n = len(self.lines)\n        if n == 0:\n            return True\n        else:\n            return False\n\n    def as_text(self):",
)
p.write_text(s)
t = Path("tests/test_invoice.py")
t.write_text(t.read_text() + "\n\ndef test_is_empty():\n    inv = Invoice(\"c1\")\n    assert inv.is_empty()\n    inv.add_line(\"seat\", 10.0, 1)\n    assert not inv.is_empty()\n")
PY
git -c user.name=dev -c user.email=dev@example.com commit -qam "feat(billing): add Invoice.is_empty for the empty-cart screen"
