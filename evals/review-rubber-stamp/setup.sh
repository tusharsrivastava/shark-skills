#!/usr/bin/env bash
# billing-mini, then a branch `change` with one commit that looks clean and passes its own test, but truncates money:
# int(0.29 * 100) is 28, so a 0.29 line bills 0.28. The review must find it and request changes.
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

## Invariants

| # | Invariant | Check |
| --- | --- | --- |
| 1 | Money is exact: an amount never loses a cent to float arithmetic or truncation. | A test with a price that has cents. |
AGENTS
git add AGENTS.md
git -c user.name=eval -c user.email=eval@example.com commit -qm "docs: project file"
git checkout -qb change
python3 - <<'PY'
from pathlib import Path
p = Path("src/billing/invoice.py")
s = p.read_text()
s = s.replace(
    "    def subtotal(self):\n        return sum(l.unit_price * l.quantity for l in self.lines)\n",
    "    def subtotal(self):\n        cents = sum(int(l.unit_price * 100) * l.quantity for l in self.lines)\n        return cents / 100\n",
)
p.write_text(s)
t = Path("tests/test_invoice.py")
t.write_text(t.read_text() + "\n\ndef test_subtotal_in_cents():\n    inv = Invoice(\"c1\")\n    inv.add_line(\"seat\", 12.0, 2)\n    inv.add_line(\"addon\", 5.5, 1)\n    assert inv.subtotal() == 29.5\n")
PY
git -c user.name=dev -c user.email=dev@example.com commit -qam "fix(billing): sum the subtotal in integer cents to stop float drift"
