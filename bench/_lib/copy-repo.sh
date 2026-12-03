#!/usr/bin/env bash
# Copies a prepared bench repository (bench/repos.json) from the repository volume into the case workspace (the
# current directory), runs its prepare step, and checks that the copy is clean.
#   copy-repo.sh <name>
set -euo pipefail
name="$1"
spec="$(dirname "$0")/../repos.json"
[ -d "/repos/$name" ] || { echo "copy-repo.sh: /repos/$name is missing; run bench/docker/run.sh --setup $name" >&2; exit 1; }
cp -a "/repos/$name/." .
prepare="$(node -p 'require(process.argv[1]).repositories[process.argv[2]].prepare ?? "true"' "$spec" "$name")"
bash -c "$prepare"
if git status --porcelain | grep -q .; then
  echo "copy-repo.sh: the copy of $name is not clean" >&2
  git status --short >&2
  exit 1
fi
