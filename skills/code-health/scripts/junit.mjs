/** JUnit XML reports: the one reader of the kit (the test baseline, the RCA gate and the test-bite check use it). */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const unescape = (v) => v.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");

function outcomeIn(inner) {
  if (/<(failure|error)\b/.test(inner)) return "failed";
  return /<skipped\b/.test(inner) ? "skipped" : "passed";
}

/** The test cases of a report, in order: { cls, name, outcome } with outcome "passed", "failed" or "skipped". */
export function junitCases(xml) {
  return [...xml.matchAll(/<testcase\b([^>]*?)(\/>|>([\s\S]*?)<\/testcase>)/g)].map((m) => {
    const attr = (n) => unescape(new RegExp(`\\b${n}="([^"]*)"`).exec(m[1])?.[1] ?? "");
    return { cls: attr("classname"), name: attr("name"), outcome: outcomeIn(m[3] ?? "") };
  });
}

const RANK = ["skipped", "passed", "failed"];

/** The outcome of a case that runs more than one time (a parametrized case): failed wins, then passed, then skipped. */
export const mergeOutcome = (a, b) => (RANK.indexOf(a) > RANK.indexOf(b) ? a : b);

/** The outcome of each case, keyed by `keyOf(case)`, in order. */
export function junitOutcomesBy(xml, keyOf) {
  const out = new Map();
  for (const c of junitCases(xml)) out.set(keyOf(c), mergeOutcome(out.get(keyOf(c)), c.outcome));
  return out;
}

const quote = (v) => `'${v.replace(/'/g, `'\\''`)}'`;

/**
 * Runs a test command that writes a JUnit report: `{files}` and `{junit}` in it are replaced.
 *
 * @returns {{ xml: string } | { error: string }} The report, or why there is none.
 */
export function runJunit(cmd, files, cwd = process.cwd()) {
  const dir = mkdtempSync(join(tmpdir(), "shark-junit-"));
  const junit = join(dir, "junit.xml");
  const command = cmd.replaceAll("{files}", files.map(quote).join(" ")).replaceAll("{junit}", quote(junit));
  const r = spawnSync("/bin/sh", ["-c", command], { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  try {
    if (existsSync(junit)) return { xml: readFileSync(junit, "utf8") };
    const tail = `${r.stdout ?? ""}${r.stderr ?? ""}`.trim().split("\n").slice(-15).join("\n");
    return { error: `The command wrote no JUnit report (exit ${r.status}).\n${tail}` };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
