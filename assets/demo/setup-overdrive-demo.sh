#!/bin/sh
# Makes the shark-overdrive demo project for a screen recording (see RECORDING.md).
#
#   sh assets/demo/setup-overdrive-demo.sh [target folder]     default: $TMPDIR/shark-overdrive-demo
#
# It copies assets/demo/overdrive/ to a new folder, adds the kit's starter security rules (.shark/rules/), turns on the
# fullscreen TUI and the side pane at start for that folder only (.claude/settings.local.json), and commits the
# result, so the session starts from a clean tree. The demo has two failing tests on purpose (splitEvenly drops the
# leftover cents); the recording fixes them.
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
kit="$(cd "$here/../.." && pwd)"
target="${1:-${TMPDIR:-/tmp}/shark-overdrive-demo}"

if [ -e "$target" ]; then
  echo "setup-overdrive-demo: $target exists. Remove it or give another folder." >&2
  exit 1
fi
mkdir -p "$target"
cp -R "$here/overdrive/." "$target/"
cd "$target"
git init -q -b main
git add -A # rules add picks the rules from the files git knows
node "$kit/skills/code-health/scripts/health.mjs" rules add >/dev/null
mkdir -p .claude
cat > .claude/settings.local.json <<'JSON'
{
  "tui": "fullscreen",
  "pluginConfigs": {
    "shark-overdrive": { "options": { "panesOnStartup": true, "dockSections": "health,waiting,session" } }
  }
}
JSON
printf '.claude/settings.local.json\n.shark/local/\n' > .gitignore
git add -A
git -c user.name="shark demo" -c user.email="demo@example.invalid" -c commit.gpgsign=false commit -q -m "ledger demo"
echo "setup-overdrive-demo: ready at $target"
echo "Next: cd \"$target\" && claude   (the steps are in $here/RECORDING.md)"
