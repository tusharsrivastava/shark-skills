#!/bin/sh
# Makes the shark-overdrive demo project for a screen recording (see RECORDING.md).
#
#   sh assets/demo/setup-overdrive-demo.sh [target folder]     default: $TMPDIR/shark-overdrive-demo
#
# It copies assets/demo/overdrive/ to a new folder, adds the kit's starter security rules (.shark/rules/), turns on the
# fullscreen TUI, the kit output style (as /shark:init sets it) and the side pane at start for that folder only
# (.claude/settings.local.json; one entry for each
# plugin id: installed from the marketplace, or loaded with --plugin-dir as @inline), and commits the
# result, so the session starts from a clean tree. The first commit is tagged v0.1.0, so the ship row shows a next
# version. The demo has two failing tests on purpose (splitEvenly drops the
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
# The questions that the Waiting block shows come from the decisions store.
D="$kit/skills/handoff/scripts/decisions.mjs"
node "$D" ask --scope money --question "Currency: one currency per ledger, or mixed currencies with a conversion table?" --recommend "one per ledger: no conversion rates to keep" >/dev/null
node "$D" ask --scope money --question "Rounding: banker's rounding (half-even) for discounts, or half-up as the shop does today?" --recommend "half-up: the receipts already use it" >/dev/null
node "$D" ask --scope money --question "formatMoney shows the symbol (EUR 12.30 as €12.30)" --default >/dev/null
mkdir -p .claude
cat > .claude/settings.local.json <<'JSON'
{
  "tui": "fullscreen",
  "outputStyle": "shark:asd-ste100",
  "pluginConfigs": {
    "shark-overdrive": { "options": { "panesOnStartup": true, "dockSections": "health,waiting,session" } },
    "shark-overdrive@shark-skills": { "options": { "panesOnStartup": true, "dockSections": "health,waiting,session" } },
    "shark-overdrive@inline": { "options": { "panesOnStartup": true, "dockSections": "health,waiting,session" } }
  }
}
JSON
printf '.claude/\n.shark/local/\n' > .gitignore
demo_git() { git -c user.name="shark demo" -c user.email="demo@example.invalid" -c commit.gpgsign=false -c tag.gpgsign=false "$@"; }
git add -A
git reset -q -- docs
demo_git commit -q -m "feat: ledger money helpers"
demo_git tag -a v0.1.0 -m "v0.1.0"
git add -A
demo_git commit -q -m "docs: the design of the ledger"
echo "setup-overdrive-demo: ready at $target"
echo "Next: cd \"$target\" && claude   (the steps are in $here/RECORDING.md)"
echo "From a kit checkout without the plugins installed: claude --plugin-dir \"$kit\" --plugin-dir \"$kit/mods/shark-overdrive\""
