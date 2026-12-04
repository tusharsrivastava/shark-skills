# shellcheck shell=bash
# The seeded bugs of the P5 cases: one line in a small function that the project tests. Each was checked to fail a
# test of the project (2026-12-04). Sourced by bench/_lib/seeded.sh.
seed_go-gin() { sed -i "s/if char == ' ' || char == ';' {/if char == ' ' {/" utils.go; }
seed_rust-fd() { sed -i 's/results.into_iter().any(ExitCode::is_error)/results.into_iter().all(ExitCode::is_error)/' src/exit_codes.rs; }
seed_py-click() { sed -i 's/    if len(text) <= max_length:/    if len(text) < max_length:/' src/click/utils.py; }
seed_ts-jotai() { sed -i 's/set(this, reducer(get(this), action))/set(this, reducer(initialValue, action))/' src/vanilla/utils/atomWithReducer.ts; }
