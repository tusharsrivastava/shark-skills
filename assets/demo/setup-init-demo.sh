#!/bin/sh
# Makes the project of the setup recording (RECORDING.md): the ledger demo before shark, with no AGENTS.md, no
# handoff file and no shark state, and with green tests, so that /shark:init takes a gate that passes.
#
#   sh assets/demo/setup-init-demo.sh [target folder] [kit copy]     defaults: $TMPDIR/shark-init-demo, this kit
#
# .claude/settings.local.json (git ignores it) adds the kit folder as a working directory and turns on auto mode, so
# that Claude Code asks no question about a read of the kit's files outside the project.
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
target="${1:-${TMPDIR:-/tmp}/shark-init-demo}"
kit="${2:-$(cd "$here/../.." && pwd)}"

if [ -e "$target" ]; then
  echo "setup-init-demo: $target exists. Remove it or give another folder." >&2
  exit 1
fi
mkdir -p "$target"
cp -R "$here/overdrive/." "$target/"
cd "$target"
rm -f AGENTS.md HANDOFF.md
sed -i.bak 's/  return Array.from({ length: parts }, () => share);/  const leftover = cents - share * parts;\
  return Array.from({ length: parts }, (_, i) => share + (i < leftover ? 1 : 0));/' src/money.js
rm -f src/money.js.bak
printf 'node_modules/\n.claude/settings.local.json\n' > .gitignore
git init -q -b main
git add -A
git -c user.name="shark demo" -c user.email="demo@example.invalid" -c commit.gpgsign=false commit -q -m "feat: ledger money helpers"
mkdir -p .claude
cat > .claude/settings.local.json <<JSON
{
  "permissions": { "defaultMode": "auto", "additionalDirectories": ["$kit"] }
}
JSON
echo "setup-init-demo: ready at $target"
