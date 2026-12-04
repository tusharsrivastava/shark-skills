/**
 * The test runs that a session started in the background, for shark:code-health (T-20261203-176c). The hook sees only
 * the start of such a run; its output goes to a file that Claude Code ends with `[exited with code N]`. The list
 * keeps each run until that line is in its file, and `settle` then records the run.
 */
import { existsSync, readFileSync, statSync } from "node:fs";

const END = /\n?\[exited with code (-?\d+)\]\s*$/;
/** How long a run stays on the list without an end line: 1 day in ms. */
export const WAIT_MS = 24 * 60 * 60 * 1000;

/**
 * The output and the exit of an ended background run, from the text of its output file.
 *
 * @param {string} text The text of the output file.
 * @returns {{ output: string, exit: "ok" | "failed" } | null} Null while the run has no end line.
 *
 * @example
 * endOf("ℹ pass 1\n[exited with code 0]\n"); // { output: "ℹ pass 1", exit: "ok" }
 */
export function endOf(text) {
  const match = END.exec(text);
  if (!match) return null;
  return { output: text.slice(0, match.index), exit: match[1] === "0" ? "ok" : "failed" };
}

function readText(path) {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

/** Whether a run can never end: its file is gone, or it waited longer than WAIT_MS. */
const isLost = (run, now) => !existsSync(run.path) || now - (run.at ?? 0) > WAIT_MS || now - statSync(run.path).mtimeMs > WAIT_MS;

/**
 * Splits the list of runs into the ended runs, each with its output and exit, and the runs that still wait.
 *
 * @param {object[]} runs The list: `{ command, cwd, path, code, at }` each, `path` the output file.
 * @param {number} now The time in ms.
 * @returns {{ ended: object[], waiting: object[] }} A lost run is in neither list.
 */
export function split(runs, now = Date.now()) {
  const ended = [];
  const waiting = [];
  for (const run of runs) {
    const end = endOf(readText(run.path) ?? "");
    if (end) ended.push({ ...run, ...end });
    else if (!isLost(run, now)) waiting.push(run);
  }
  return { ended, waiting };
}
