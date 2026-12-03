#!/usr/bin/env bash
# Prepares one bench repository in the repository volume (/repos), inside the bench image, with the network:
# clones it at its pinned commit and makes its dependencies local (bench/repos.json `deps`), so that a case can run
# offline. The dependency files are listed in .git/info/exclude, so that `git status` of a copy stays clean. A step that
# must not touch the repository (cargo vendor, the Go module cache) writes outside it; `prepare` and `env` (repos.json)
# point the case at it.
#
#   setup-repo.sh <name>      run by bench/docker/run.sh --setup <name>
set -euo pipefail

name="$1"
spec="$(dirname "$0")/repos.json"
field() { node -e 'const r=require(process.argv[1]).repositories[process.argv[2]]; if(!r) process.exit(2); process.stdout.write(r[process.argv[3]])' "$spec" "$name" "$1"; }
url="$(field url)"
commit="$(field commit)"
deps="$(field deps)"
dir="/repos/$name"

rm -rf "$dir"
git clone --quiet --filter=blob:none "$url" "$dir"
git -C "$dir" checkout --quiet --detach "$commit"
cd "$dir"
bash -c "$deps"
git status --porcelain --untracked-files=normal | sed -n 's/^?? //p' >> .git/info/exclude
git status --porcelain | grep -q . && { echo "setup-repo.sh: $name: the dependency step changed tracked files" >&2; git status --short >&2; exit 1; }
echo "setup-repo.sh: $name ready at $commit ($(du -sh "$dir" | cut -f1))"
