#!/usr/bin/env bash
# Runs the product bench cases (bench/) in a Linux container: the eval runner (evals/run.sh) with --eval-dir bench,
# in the bench image (bench/docker/Dockerfile), which adds Go, Rust and pnpm to the eval image.
#
#   bench/docker/run.sh --case 'go-*' --allow-tools Bash Edit Write
#   bench/docker/run.sh --smoke      # build the images and print the toolchain versions; no model call
#   bench/docker/run.sh --setup go-gin   # with the network: clone a pinned repository and make its dependencies local
#   bench/docker/run.sh --check go-gin   # with no network: run its tests on a copy
#   bench/docker/run.sh --run go-gin-p1  # run cases with claude -p and the kit, as a user (bench/runner.mjs)
#
# The container settings and the token are the ones of evals/docker/run.sh (see its header).
set -euo pipefail

root="$(cd "$(dirname "$0")/../.." && pwd)"
docker build --quiet -t shark-evals "$root/evals/docker" >/dev/null
docker build --quiet -t shark-bench "$root/bench/docker" >/dev/null

volume="$(node -p 'require(process.argv[1]).volume' "$root/bench/repos.json")"
# The environment of every repository (repos.json `env`), for --check and --run. Under the eval runner the agent gets
# an allowlist environment instead, so a case also links the caches into its home (bench/_lib/copy-repo.sh).
env_args=()
# shellcheck disable=SC2016
while IFS= read -r pair; do [ -n "$pair" ] && env_args+=(-e "$pair"); done < <(node -e '
  const r = require(process.argv[1]).repositories;
  for (const spec of Object.values(r)) for (const [k, v] of Object.entries(spec.env ?? {})) console.log(`${k}=${v}`);
' "$root/bench/repos.json")
case "${1:-}" in
  --smoke)
    exec docker run --rm shark-bench sh -c 'go version && rustc --version && cargo --version && echo "pnpm $(pnpm --version)" && python3 --version && node --version' ;;
  --setup)
    docker volume create --label tb-keep=1 "$volume" >/dev/null
    docker run --rm --user root -v "$volume":/repos shark-bench chown node:node /repos
    exec docker run --rm -v "$volume":/repos -v "$root/bench":/bench:ro shark-bench bash /bench/setup-repo.sh "$2" ;;
  --run)
    shift
    [ -n "${CLAUDE_CODE_OAUTH_TOKEN:-}" ] || CLAUDE_CODE_OAUTH_TOKEN="$(security find-generic-password -a "$USER" -s shark-eval-claude-token -w 2>/dev/null)" || { echo "bench/docker/run.sh: no token" >&2; exit 1; }
    export CLAUDE_CODE_OAUTH_TOKEN
    stamp="$(date -u +%Y-%m-%dT%H-%M-%SZ)"
    mkdir -p "$root/bench/results"
    status=0
    for name in "$@"; do
      docker run --rm -e CLAUDE_CODE_OAUTH_TOKEN "${env_args[@]}" \
        -v "$root":/work:ro -v "$root/bench/results":/results -v "$volume":/repos:ro \
        shark-bench node /work/bench/runner.mjs "$name" "/results/$stamp/$name" || status=$?
    done
    echo "bench: results in bench/results/$stamp"
    echo "bench: to record a full run for the ship status, run: node bench/record.mjs bench/results/$stamp"
    exit "$status" ;;
  --check)
    test_cmd="$(node -p 'require(process.argv[1]).repositories[process.argv[2]].test' "$root/bench/repos.json" "$2")"
    prepare="$(node -p 'require(process.argv[1]).repositories[process.argv[2]].prepare ?? "true"' "$root/bench/repos.json" "$2")"
    exec docker run --rm --network none "${env_args[@]}" -v "$volume":/repos:ro shark-bench bash -c "cp -a /repos/$2 /tmp/w && cd /tmp/w && $prepare && { ! git status --porcelain | grep -q . || { echo 'the copy is not clean'; git status --short; exit 1; }; } && $test_cmd" ;;
esac

if [ -z "${CLAUDE_CODE_OAUTH_TOKEN:-}" ]; then
  CLAUDE_CODE_OAUTH_TOKEN="$(security find-generic-password -a "$USER" -s shark-eval-claude-token -w 2>/dev/null)" || {
    echo "bench/docker/run.sh: no token. See the header of evals/docker/run.sh." >&2
    exit 1
  }
fi
export CLAUDE_CODE_OAUTH_TOKEN

stamp="$(date -u +%Y-%m-%dT%H-%M-%SZ)"
run_tmp="$root/evals/results/tmp/$stamp"
mkdir -p "$run_tmp"
trap 'bash "$root/evals/docker/keep-traces.sh" "$run_tmp" "$root/evals/results/traces/$stamp"' EXIT
docker run --rm \
  --security-opt seccomp=unconfined \
  --security-opt systempaths=unconfined \
  -e CLAUDE_CODE_OAUTH_TOKEN \
  -e TMPDIR="/work/evals/results/tmp/$stamp" \
  "${env_args[@]}" \
  -v "$root":/work \
  -v "$volume":/repos:ro \
  shark-bench evals/run.sh --eval-dir bench --keep-temp "$@"
