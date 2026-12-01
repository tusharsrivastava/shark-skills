/**
 * The test record, for shark:code-health: how the test runs of one source code fold into a record, and which state
 * a record gives. One owner for the working record (hooks/test-results.mjs) and for the staged record
 * (skills/commit-blocks verify-staged.mjs). A run is the object that readTestRuns gives (test-runs.mjs).
 */

/** Whether a step ran tests; a step that only lists or builds tests is a run only when it fails. */
export const isTestRun = (run) => !run.idle || run.failed > 0 || run.failing === true;

/** A run that says something: it has counts, or its exit code is the test's own. */
export const isCounted = (run) => !run.cut || run.exit === "ok";

/** A counted run in which a test ran, as far as its counts say: only such a run is green (D-20261201-7580) or clears a red one (D-20261201-4745). */
export const hasRun = (run) => isCounted(run) && run.passed !== 0;

export const isRed = (run) => run.failed > 0 || run.failing === true;

/** Whether a run is only a part of its row that no summary shows to be tests (D-20261201-53a2). */
export const isRowPart = (run) => run.part === true && run.passed === null;

const globOf = (arg) => new RegExp(`^${arg.replace(/[.+^$(){}|[\]\\]/g, "\\$&").replace(/\*\*/g, "\u0000").replace(/\*/g, "[^/]*").replace(/\u0000/g, ".*")}((/|::).*)?$`);

/** Whether the paths of a run hold all paths of another run; no path means everything. A path that is not known (null) holds nothing. */
function coversPaths(wide, small) {
  if (!wide.length) return true;
  const known = wide.filter((w) => w !== null);
  return small.length > 0 && small.every((a) => a !== null && known.some((w) => w === a || globOf(w).test(a)));
}

/**
 * Whether a run tested at least what another run tested: the same runner and folder, and all of its paths. A run with a
 * flag that is not known covers only a run with the same text (D-20261201-4745). A run of everything covers a failure
 * with no test result (D-20261201-afc1).
 */
export function covers(wide, small) {
  if (wide.key === small.key) return true;
  const isSure = ![wide.narrow, wide.idle, wide.unknown].some(Boolean);
  const isSame = ["dir", "name", "base"].every((k) => wide[k] === small[k]);
  if (!isSure || !isSame) return false;
  return (small.exitOnly && wide.scope === "whole") || (!small.unknown && coversPaths(wide.args, small.args));
}

/** The keys of the red runs that a green run clears: the ones it covers, whatever the text of their command was. */
function clearedBy(run, runs) {
  if (!hasRun(run) || isRed(run)) return [];
  return [...runs].filter(([, old]) => isRed(old) && covers(run, old)).map(([key]) => key);
}

/**
 * Folds a run into the runs of a record, a Map from the key of a run to the run. A green run removes the red runs that it
 * covers. A run is stored under its key, but a red run is not replaced by a run that says nothing.
 * Returns the new runs and the keys that the run cleared; `runs` does not change.
 */
export function fold(runs, run) {
  const next = new Map(runs);
  const cleared = clearedBy(run, next);
  for (const key of cleared) next.delete(key);
  const isKept = isRed(run) || hasRun(run) || !next.has(run.key) || !isRed(next.get(run.key));
  if (isKept && isTestRun(run)) next.set(run.key, run);
  return { runs: next, cleared };
}

/** Folds a list of runs, in order, into the runs of a record. Returns the new runs and the keys that the runs cleared. */
export function foldAll(runs, list) {
  return list.reduce(
    (acc, run) => {
      const next = fold(acc.runs, run);
      return { runs: next.runs, cleared: [...acc.cleared, ...next.cleared] };
    },
    { runs, cleared: [] },
  );
}

const coverageOf = (runs) => (runs.some((run) => run.scope === "whole") ? "whole" : "partial");

/** The runs of a `gate:*` row when the project has one, else all; never a part that is no test. */
const ofGate = (runs, gateKeys) => runs.filter((run) => !isRowPart(run) && (!gateKeys.length || gateKeys.includes(run.name)));

/**
 * The state of a list of runs on one source code: "red" when one failed, "green" (with its coverage "whole" or "partial")
 * when a test ran in a run of the gate, else "stale", with `ranNoTest: true` when a counted run of the gate ran no test.
 * `gateKeys` are the `gate:*` keys of the project.
 */
export function stateOf(runs, gateKeys) {
  if (runs.some(isRed)) return { state: "red", coverage: null };
  const gate = ofGate(runs, gateKeys);
  const counted = gate.filter(hasRun);
  if (counted.length) return { state: "green", coverage: coverageOf(counted) };
  return { state: "stale", coverage: null, ...(gate.some((run) => isCounted(run) && !hasRun(run)) ? { ranNoTest: true } : {}) };
}
