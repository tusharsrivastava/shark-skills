/**
 * The test record, for shark:code-health: how the test runs of one source code fold into a record, and which state
 * a record gives. One owner for the working record (hooks/test-results.mjs) and for the staged record
 * (skills/commit-blocks verify-staged.mjs). A run is the object that readTestRuns gives (test-runs.mjs).
 */

/** Whether a step ran tests; a step that only lists or builds tests is a run only when it fails. */
export const isTestRun = (run) => !run.idle || run.failed > 0 || run.failing === true;

/** A run that says something: it has counts, or its exit code is the test's own. */
export const isCounted = (run) => !run.cut || run.exit === "ok";

/** Whether a run can be dismissed: its failed exit code is the only sign of a failure, so it has no test result (D-20261201-5f8a). */
export const isDismissable = (run) => run.exitOnly === true && run.passed === null && !(run.failed > 0);

/** Whether a run was dismissed, with its reason: it is not red and not green. A dismissal of another run does not count. */
export const isDismissed = (run) => isDismissable(run) && typeof run.dismissed?.reason === "string";

/** A counted run in which a test ran, as far as its counts say: only such a run is green (D-20261201-7580) or clears a red one (D-20261201-4745). */
export const hasRun = (run) => isCounted(run) && run.passed !== 0 && !isDismissed(run);

export const isRed = (run) => !isDismissed(run) && (run.failed > 0 || run.failing === true);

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

/**
 * Whether a run is a doubt: a red run in a folder that shark does not know, which puts the record of the repository
 * in doubt. It has no test result and can be dismissed.
 */
export const isDoubt = (run) => run.doubt === true;

/** Whether a run is a counted run of the whole suite that ran a test, green or red; it ends each doubt of its record. */
const endsDoubts = (run) => isTestRun(run) && run.scope === "whole" && !isDoubt(run) && (isRed(run) || hasRun(run));

/** The keys of the red runs that a run clears: the ones that a green run covers, whatever the text of their command was, and each doubt that a run of the whole suite ends. */
function clearedBy(run, runs) {
  const doubts = endsDoubts(run) ? [...runs].filter(([, old]) => isDoubt(old)).map(([key]) => key) : [];
  if (!hasRun(run) || isRed(run)) return doubts;
  const covered = [...runs].filter(([, old]) => isRed(old) && covers(run, old)).map(([key]) => key);
  return [...new Set([...doubts, ...covered])];
}

/** The run after an older run of its step: a failure with no test result does not hide that a test failed in the older one. */
function afterOlder(run, old) {
  if (!run.exitOnly || !old || !isRed(old) || isDismissable(old)) return run;
  const { exitOnly: _exitOnly, ...failed } = run;
  return failed;
}

/**
 * Whether a run says nothing (no counts, no exit code of its own, no failure) and a green run of the same code in
 * `runs` covers it: then it does not go into the record (D-20261205-2699, a narrowing of D-20261129-29e5).
 */
export const isCoveredSilence = (run, runs) => !isCounted(run) && !isRed(run) && [...runs.values()].some((old) => hasRun(old) && !isRed(old) && covers(old, run));

/** Whether a run goes into the record in place of the run `old` of its key (or none): a pending run, and a run that says nothing, replace a counted or a red run. */
function isKept(run, old) {
  const isPending = run.pending === true && !isRed(run) && old && isCounted(old);
  return !isPending && (isRed(run) || hasRun(run) || !old || !isRed(old));
}

/**
 * Folds a run into the runs of a record, a Map from the key of a run to the run. A green run removes the red runs that it
 * covers, and a run that says nothing does not go in over a green run that covers it. A run is stored under its key, but a run that says nothing replaces no red run, and a pending run (a background start) replaces no counted run, and a red run with a
 * test result is not replaced by one that can be dismissed.
 * Returns the new runs and the keys that the run cleared; `runs` does not change.
 */
export function fold(runs, run) {
  const next = new Map(runs);
  const cleared = clearedBy(run, next);
  for (const key of cleared) next.delete(key);
  const old = next.get(run.key);
  if (isKept(run, old) && isTestRun(run) && !isCoveredSilence(run, next)) next.set(run.key, afterOlder(run, old));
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

/**
 * Gives the one verdict of the shown test run, for the pane and the gate marks.
 *
 * @param run - The shown run, with `failed`, `failing`, `cut` and `exit`.
 * @param state - The test state of the code: "red", "green" or "stale".
 * @param coverage - The coverage of a green state: "whole" or "partial".
 * @returns "red" on a failure, else "old" when the run is stale or cut without an ok exit, else "partial", else "green".
 *
 * @example
 * ```js
 * verdictOf({ failed: 0 }, "green", "partial"); // "partial"
 * ```
 */
export function verdictOf(run, state, coverage) {
  if ((run.failed ?? 0) > 0 || run.failing === true) return "red";
  if (state === "stale" || (run.cut === true && run.exit !== "ok")) return "old";
  return state === "green" && coverage === "partial" ? "partial" : "green";
}

/** Whether the counted runs hold every step of a row that has more than one: the steps ran on the same code (D-20261203-2bf2). */
const holdsRow = (run, runs) => run.of?.every((command) => runs.some((other) => other.name === run.name && other.base === command));

const coverageOf = (runs) => (runs.some((run) => run.scope === "whole" || holdsRow(run, runs)) ? "whole" : "partial");

/** The runs of a `gate:*` row when the project has one, else all; never a part that is no test. */
const ofGate = (runs, gateKeys) => runs.filter((run) => !isRowPart(run) && (!gateKeys.length || gateKeys.includes(run.name)));

/** The counted run of the gate that stands for a green state: the latest one. */
export const gateRunOf = (runs, gateKeys) => ofGate(runs, gateKeys).filter(hasRun).reduce((last, run) => (!last || run.at >= last.at ? run : last), undefined);

/** The reason fields of a state that is not green: `ranNoTest`, `notGate`, `unread`. */
export const reasonsOf = ({ ranNoTest, notGate, unread }) => ({ ...(ranNoTest ? { ranNoTest } : {}), ...(notGate ? { notGate } : {}), ...(unread ? { unread } : {}) });

/** Why no run of the gate is counted: a counted gate run ran no test, a gate run has no result to read, or only runs that are not the gate ran. */
function staleReasons(runs, gate) {
  return reasonsOf({
    ranNoTest: gate.some((run) => isCounted(run) && !hasRun(run)),
    unread: gate.some((run) => !isCounted(run) && !isDismissed(run)),
    notGate: runs.some((run) => !gate.includes(run) && !isRowPart(run) && hasRun(run)),
  });
}

/**
 * The state of a list of runs on one source code: "red" when one failed, "green" (with its coverage "whole" or "partial")
 * when a test ran in a run of the gate, else "stale" with the reasons of staleReasons.
 * `gateKeys` are the `gate:*` keys of the project.
 */
export function stateOf(runs, gateKeys) {
  if (runs.some(isRed)) return { state: "red", coverage: null };
  const gate = ofGate(runs, gateKeys);
  const counted = gate.filter(hasRun);
  if (counted.length) return { state: "green", coverage: coverageOf(counted) };
  return { state: "stale", coverage: null, ...staleReasons(runs, gate) };
}
