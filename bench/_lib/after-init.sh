#!/usr/bin/env bash
# Copies a prepared bench repository into the case workspace as it stands after a passing /shark:init: the init files
# of its P1 run (bench/_fixtures/<name>/) and the .gitignore lines of init, committed as "chore: shark init".
#   after-init.sh <name>
set -euo pipefail
name="$1"
here="$(cd "$(dirname "$0")" && pwd)"
"$here/copy-repo.sh" "$name"
cp -R "$here/../_fixtures/$name/." .
printf '\n.claude/mcp-debugger.log\n.shark/local/\n.bench/\n' >> .gitignore
git add -A
git -c user.name=bench -c user.email=bench@example.com commit -q -m "chore: shark init"
