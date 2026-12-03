#!/usr/bin/env bash
# Runs the product bench cases (bench/) in a Linux container: the eval runner (evals/run.sh) with --eval-dir bench,
# in the bench image (bench/docker/Dockerfile), which adds Go, Rust and pnpm to the eval image.
#
#   bench/docker/run.sh --case 'go-*' --allow-tools Bash Edit Write
#   bench/docker/run.sh --smoke      # build the images and print the toolchain versions; no model call
#
# The container settings and the token are the ones of evals/docker/run.sh (see its header).
set -euo pipefail

root="$(cd "$(dirname "$0")/../.." && pwd)"
docker build --quiet -t shark-evals "$root/evals/docker" >/dev/null
docker build --quiet -t shark-bench "$root/bench/docker" >/dev/null

if [ "${1:-}" = "--smoke" ]; then
  exec docker run --rm shark-bench sh -c 'go version && rustc --version && cargo --version && echo "pnpm $(pnpm --version)" && python3 --version && node --version'
fi

if [ -z "${CLAUDE_CODE_OAUTH_TOKEN:-}" ]; then
  CLAUDE_CODE_OAUTH_TOKEN="$(security find-generic-password -a "$USER" -s shark-eval-claude-token -w 2>/dev/null)" || {
    echo "bench/docker/run.sh: no token. See the header of evals/docker/run.sh." >&2
    exit 1
  }
fi
export CLAUDE_CODE_OAUTH_TOKEN

mkdir -p "$root/evals/results/tmp"
docker run --rm \
  --security-opt seccomp=unconfined \
  --security-opt systempaths=unconfined \
  -e CLAUDE_CODE_OAUTH_TOKEN \
  -e TMPDIR=/work/evals/results/tmp \
  -v "$root":/work \
  shark-bench evals/run.sh --eval-dir bench "$@"
