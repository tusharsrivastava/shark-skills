#!/usr/bin/env node
/**
 * Records a product bench run for the ship status (T-20261203-7f07): writes .shark/bench/result.json with the source
 * fingerprint of the kit, so that the ship factor "not bench tested" clears while the source stays the same. The
 * fingerprint leaves out the test files of test-files.cjs, and the record names them as `skip` (D-20261205-dd5f).
 *
 *   node bench/record.mjs bench/results/<stamp>
 *
 * A run passes only when its folder has a result for every case of bench/ and each one passed.
 * Exit codes: 0 recorded and passed; 1 recorded and not passed; 2 a usage error.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { BENCH_RESULT, codeFingerprint, loadProject } from "../skills/code-health/scripts/health.mjs";
import TEST_FILES from "../test-files.cjs";

const BENCH = dirname(fileURLToPath(import.meta.url));

/** The cases of the bench: each folder with a prompt.md. */
export const benchCases = (bench = BENCH) =>
  readdirSync(bench, { withFileTypes: true }).filter((d) => d.isDirectory() && existsSync(join(bench, d.name, "prompt.md"))).map((d) => d.name).sort();

/**
 * The record of one results folder.
 *
 * @param {string} folder The results folder of one run (bench/results/<stamp>).
 * @param {string[]} cases The cases that a full run has.
 * @returns {{ passed: boolean, cases: { case: string, passed: boolean }[], missing: string[] }}
 */
export function recordOf(folder, cases) {
  const ran = cases.filter((c) => existsSync(join(folder, c, "result.json"))).map((c) => ({ case: c, passed: JSON.parse(readFileSync(join(folder, c, "result.json"), "utf8")).passed === true }));
  const missing = cases.filter((c) => !ran.some((r) => r.case === c));
  return { passed: missing.length === 0 && ran.every((r) => r.passed), cases: ran, missing };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const folder = process.argv[2];
  if (!folder || !existsSync(folder)) {
    process.stderr.write("usage: record.mjs bench/results/<stamp>\n");
    process.exit(2);
  }
  const project = loadProject(resolve(BENCH, ".."));
  const record = recordOf(resolve(folder), benchCases());
  const out = { code: codeFingerprint(project, new RegExp(TEST_FILES)), skip: TEST_FILES, ranAt: new Date().toISOString(), ...record };
  mkdirSync(join(project.root, dirname(BENCH_RESULT)), { recursive: true });
  writeFileSync(join(project.root, BENCH_RESULT), `${JSON.stringify(out, null, 1)}\n`);
  process.stdout.write(`bench: ${out.passed ? "passed" : "not passed"}; ${record.cases.filter((c) => c.passed).length} of ${record.cases.length + record.missing.length} cases${record.missing.length ? `; missing: ${record.missing.join(", ")}` : ""}. Wrote ${BENCH_RESULT}.\n`);
  process.exit(out.passed ? 0 : 1);
}
