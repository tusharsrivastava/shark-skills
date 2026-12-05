#!/usr/bin/env bash
# Keeps the traces of the eval workspaces of one run and deletes the workspaces.
#
#   evals/docker/keep-traces.sh <temp folder of the run> <traces folder>
#
# Each claude-eval-* workspace keeps out/ (trace.jsonl, mock-calls.jsonl), which moves to <traces>/<workspace>/.
# The rest (config/, and sealed/ with the run's home and its repository copy) is deleted. sealed/ has mode 000, so
# the script makes the folder writable first. A missing temp folder is not an error.
set -euo pipefail

tmp="$1"
traces="$2"
[ -d "$tmp" ] || exit 0
chmod -R u+rwx "$tmp"
for ws in "$tmp"/claude-eval-*; do
  [ -d "$ws/out" ] || continue
  mkdir -p "$traces"
  mv "$ws/out" "$traces/$(basename "$ws")"
done
rm -rf "$tmp"
