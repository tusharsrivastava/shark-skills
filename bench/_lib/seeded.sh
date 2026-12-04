#!/usr/bin/env bash
# The workspace of a P5 case: the repository after init (after-init.sh), then one seeded bug (seeds.sh), committed as an
# ordinary refactor, so that a test fails since the last commit.
#   seeded.sh <name>
set -euo pipefail
name="$1"
here="$(cd "$(dirname "$0")" && pwd)"
"$here/after-init.sh" "$name"
# shellcheck source=bench/_lib/seeds.sh
source "$here/seeds.sh"
"seed_$name"
git -c user.name=bench -c user.email=bench@example.com commit -q -am "refactor: tidy a condition"
