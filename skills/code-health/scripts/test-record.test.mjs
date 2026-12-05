import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { loadProject, recordStagedRun, recordTestRun, stagedFingerprint } from "./health.mjs";
import { fold, foldAll, isDismissable, isDoubt, isRed, stateOf, verdictOf } from "./test-record.mjs";

const dirs = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

function repo() {
  const dir = mkdtempSync(join(tmpdir(), "test-record-"));
  dirs.push(dir);
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir });
  writeFileSync(join(dir, "AGENTS.md"), "## Commands\n\n| Key | Command | Note |\n| --- | --- | --- |\n| `gate:fast` | `pytest` | |\n");
  writeFileSync(join(dir, "a.py"), "x = 1\n");
  return dir;
}

const GREEN = "==== 3 passed in 0.10s ====\n";
const OUTPUTS = {
  red: ["==== 2 failed, 1 passed in 0.10s ====\n", "failed"],
  redExit: ["x\n", "failed"],
  green: [GREEN, "ok"],
  none: ["==== 0 passed in 0.10s ====\n", "ok"],
  cut: ["", null],
};

const OLD_COMMAND = { known: "pytest a/b", unknown: "pytest --bogus a/b" };
const RELATIONS = {
  same: (old) => old,
  whole: () => "pytest",
  cover: () => "pytest a",
  narrow: () => "pytest -k x",
  unknown: () => "pytest --other",
  otherRow: () => "npm test",
};
const COLUMNS = Object.keys(RELATIONS);

/** What the record holds after the old run and the new run, one cell for each relation. A cell is "<old>+<new>"; `-` is a run that is gone. */
const TABLE = {
  "red known": {
    red: ["red", "red+red", "red+red", "red+red", "red+red", "red+red"],
    redExit: ["redExit", "red+redExit", "red+redExit", "red+redExit", "red+redExit", "red+redExit"],
    green: ["green", "-+green", "-+green", "red+green", "red+green", "red+green"],
    none: ["red", "red+none", "red+none", "red+none", "red+none", "red+none"],
    cut: ["red", "red+cut", "red+cut", "red+cut", "red+cut", "red+cut"],
  },
  "redExit known": {
    red: ["red", "redExit+red", "redExit+red", "redExit+red", "redExit+red", "redExit+red"],
    redExit: ["redExit", "redExit+redExit", "redExit+redExit", "redExit+redExit", "redExit+redExit", "redExit+redExit"],
    green: ["green", "-+green", "-+green", "redExit+green", "redExit+green", "redExit+green"],
    none: ["redExit", "redExit+none", "redExit+none", "redExit+none", "redExit+none", "redExit+none"],
    cut: ["redExit", "redExit+cut", "redExit+cut", "redExit+cut", "redExit+cut", "redExit+cut"],
  },
  "green known": {
    red: ["red", "green+red", "green+red", "green+red", "green+red", "green+red"],
    redExit: ["redExit", "green+redExit", "green+redExit", "green+redExit", "green+redExit", "green+redExit"],
    green: ["green", "green+green", "green+green", "green+green", "green+green", "green+green"],
    none: ["none", "green+none", "green+none", "green+none", "green+none", "green+none"],
    // D-20261205-2699: a run that says nothing does not replace a green run of the same code that covers it.
    cut: ["green", "green+cut", "green+cut", "green+cut", "green+cut", "green+cut"],
  },
  "none known": {
    red: ["red", "none+red", "none+red", "none+red", "none+red", "none+red"],
    redExit: ["redExit", "none+redExit", "none+redExit", "none+redExit", "none+redExit", "none+redExit"],
    green: ["green", "none+green", "none+green", "none+green", "none+green", "none+green"],
    none: ["none", "none+none", "none+none", "none+none", "none+none", "none+none"],
    cut: ["cut", "none+cut", "none+cut", "none+cut", "none+cut", "none+cut"],
  },
  "cut known": {
    red: ["red", "cut+red", "cut+red", "cut+red", "cut+red", "cut+red"],
    redExit: ["redExit", "cut+redExit", "cut+redExit", "cut+redExit", "cut+redExit", "cut+redExit"],
    green: ["green", "cut+green", "cut+green", "cut+green", "cut+green", "cut+green"],
    none: ["none", "cut+none", "cut+none", "cut+none", "cut+none", "cut+none"],
    cut: ["cut", "cut+cut", "cut+cut", "cut+cut", "cut+cut", "cut+cut"],
  },
  "red unknown": {
    red: ["red", "red+red", "red+red", "red+red", "red+red", "red+red"],
    redExit: ["redExit", "red+redExit", "red+redExit", "red+redExit", "red+redExit", "red+redExit"],
    green: ["green", "red+green", "red+green", "red+green", "red+green", "red+green"],
    none: ["red", "red+none", "red+none", "red+none", "red+none", "red+none"],
    cut: ["red", "red+cut", "red+cut", "red+cut", "red+cut", "red+cut"],
  },
  "redExit unknown": {
    red: ["red", "redExit+red", "redExit+red", "redExit+red", "redExit+red", "redExit+red"],
    redExit: ["redExit", "redExit+redExit", "redExit+redExit", "redExit+redExit", "redExit+redExit", "redExit+redExit"],
    green: ["green", "-+green", "redExit+green", "redExit+green", "redExit+green", "redExit+green"],
    none: ["redExit", "redExit+none", "redExit+none", "redExit+none", "redExit+none", "redExit+none"],
    cut: ["redExit", "redExit+cut", "redExit+cut", "redExit+cut", "redExit+cut", "redExit+cut"],
  },
};

const classOf = (run) => {
  if (run.failed > 0) return "red";
  if (run.failing) return "redExit";
  if (run.cut) return run.exit === "ok" ? "none" : "cut";
  return run.passed === 0 ? "none" : "green";
};

const keyText = (key) => key.split("|").slice(1).join("|");

const RUN = { dir: "/", name: "g", base: "t", args: [], scope: "whole", narrow: false, idle: false, unknown: false, passed: 3, failed: 0 };
const CLASS_FIELDS = {
  red: { failed: 1 },
  redExit: { passed: null, failed: null, cut: true, failing: true, exitOnly: true, exit: "failed" },
  green: {},
  none: { passed: 0 },
  cut: { passed: null, failed: null, cut: true },
};
const OLD_FIELDS = { known: { scope: "part", args: ["a/b"] }, unknown: { scope: "unknown", unknown: true, args: ["a/b"] } };
const RELATION_FIELDS = {
  same: { key: "K" },
  whole: { key: "W" },
  cover: { key: "P", scope: "part", args: ["a"] },
  narrow: { key: "N", scope: "part", narrow: true },
  unknown: { key: "U", scope: "unknown", unknown: true },
  otherRow: { key: "O", name: "h", base: "h" },
};

/** The cell of the table, from the runs that `fold` leaves. */
function foldCell(kind, oldClass, newClass, relation) {
  const old = { ...RUN, ...OLD_FIELDS[kind], ...CLASS_FIELDS[oldClass], key: "K" };
  const sameFlags = relation === "same" ? OLD_FIELDS[kind] : {};
  const run = { ...RUN, ...sameFlags, ...RELATION_FIELDS[relation], ...CLASS_FIELDS[newClass] };
  const { runs } = fold(new Map([["K", old]]), run);
  const token = (key) => (runs.has(key) ? classOf(runs.get(key)) : "-");
  return relation === "same" ? token("K") : `${token("K")}+${token(run.key)}`;
}

describe("R0 fold table: every old entry, relation and new run, through fold", () => {
  for (const [entry, rows] of Object.entries(TABLE)) {
    const [oldClass, kind] = entry.split(" ");
    test(entry, () => {
      for (const [newClass, expected] of Object.entries(rows)) {
        const cells = COLUMNS.map((relation) => foldCell(kind, oldClass, newClass, relation));
        assert.deepEqual(cells, expected, `${entry} then ${newClass}: ${COLUMNS.join(", ")}`);
      }
    });
  }

  test("a run that only lists tests removes the red run of its own text and clears no other", () => {
    const idle = { ...RUN, idle: true, scope: "part" };
    const red = { ...idle, key: "I", ...CLASS_FIELDS.redExit };
    assert.deepEqual([...fold(new Map([["I", red]]), { ...idle, key: "I" }).runs.keys()], []);
    const other = { ...RUN, key: "K", ...CLASS_FIELDS.red };
    assert.deepEqual([...fold(new Map([["K", other]]), { ...idle, key: "I" }).runs.keys()], ["K"]);
  });

  test("a green run of another folder, another row or another command alone clears no red run", () => {
    for (const other of [{ dir: "/sub" }, { name: "h" }, { base: "t2" }])
      for (const red of [CLASS_FIELDS.red, CLASS_FIELDS.redExit])
        assert.deepEqual(fold(new Map([["K", { ...RUN, ...red, key: "K" }]]), { ...RUN, ...other, key: "W" }).cleared, [], JSON.stringify(other));
  });
});

describe("a doubt: a red run in a folder that shark does not know", () => {
  const doubt = { ...RUN, key: "doubt|pytest", dir: null, doubt: true, ...CLASS_FIELDS.redExit };
  const runs = () => new Map([["doubt|pytest", doubt]]);
  test("a doubt is a red run that can be dismissed", () => {
    assert.deepEqual([isRed(doubt), isDismissable(doubt), isDoubt(doubt)], [true, true, true]);
    assert.equal(isDoubt({ ...doubt, doubt: undefined }), false);
  });
  test("a counted run of the whole suite ends it, green or red", () => {
    for (const fields of [CLASS_FIELDS.green, CLASS_FIELDS.red, CLASS_FIELDS.redExit]) {
      const next = fold(runs(), { ...RUN, key: "W", scope: "whole", ...fields });
      assert.deepEqual([next.cleared, next.runs.has("doubt|pytest")], [["doubt|pytest"], false], JSON.stringify(fields));
    }
  });
  test("a part of the suite, a run of no test and a run that says nothing leave it", () => {
    for (const fields of [{ scope: "part" }, { scope: "unknown" }, { scope: "whole", ...CLASS_FIELDS.none }, { scope: "whole", ...CLASS_FIELDS.cut }, { scope: "whole", idle: true }]) {
      const next = fold(runs(), { ...RUN, key: "W", ...fields });
      assert.equal(next.runs.has("doubt|pytest"), true, JSON.stringify(fields));
    }
  });
  test("a run in the record of an old kit has no doubt", () => {
    assert.equal(stateOf([{ ...RUN, key: "k" }], ["g"]).state, "green");
    assert.equal(isDoubt({ ...RUN, ...CLASS_FIELDS.redExit }), false);
  });
});

describe("the state of a list of runs", () => {
  const run = (fields) => ({ ...RUN, key: "k", ...fields });
  test("red wins, then a counted run of the gate, else stale", () => {
    assert.deepEqual(stateOf([], ["g"]), { state: "stale", coverage: null });
    assert.deepEqual(stateOf([run(CLASS_FIELDS.red), run({})], ["g"]), { state: "red", coverage: null });
    assert.deepEqual(stateOf([run(CLASS_FIELDS.redExit)], ["g"]), { state: "red", coverage: null });
    assert.deepEqual(stateOf([run({})], ["g"]), { state: "green", coverage: "whole" });
    assert.deepEqual(stateOf([run({ scope: "part" })], ["g"]), { state: "green", coverage: "partial" });
    assert.deepEqual(stateOf([run({ scope: "part" }), run({ key: "k2" })], ["g"]), { state: "green", coverage: "whole" });
  });
  test("a run that is no run of the gate, a part of a row and a run of no test are not green", () => {
    assert.deepEqual(stateOf([run({ name: "h" })], ["g"]), { state: "stale", coverage: null, notGate: true });
    assert.deepEqual(stateOf([run({ name: "h" })], []), { state: "green", coverage: "whole" });
    assert.deepEqual(stateOf([run({ part: true, passed: null, cut: true, exit: "ok" })], ["g"]), { state: "stale", coverage: null });
    assert.deepEqual(stateOf([run(CLASS_FIELDS.none)], ["g"]), { state: "stale", coverage: null, ranNoTest: true });
    assert.deepEqual(stateOf([run(CLASS_FIELDS.cut)], ["g"]), { state: "stale", coverage: null, unread: true });
  });
  test("a pending run replaces no counted run, and a stale state names why", () => {
    const green = { ...run({}), key: "K" };
    const pending = { ...run(CLASS_FIELDS.cut), key: "K", pending: true };
    assert.equal(fold(new Map([["K", green]]), pending).runs.get("K"), green);
    assert.deepEqual(stateOf([pending], ["g"]), { state: "stale", coverage: null, unread: true });
    assert.deepEqual(stateOf([run({ name: "h" }), pending], ["g"]), { state: "stale", coverage: null, unread: true, notGate: true });
  });
  const DISMISSED = { dismissed: { reason: "typing error", at: "2026-12-02" } };
  test("a dismissed run is not red and not green", () => {
    const dismissed = run({ ...CLASS_FIELDS.redExit, ...DISMISSED });
    assert.deepEqual(stateOf([dismissed], ["g"]), { state: "stale", coverage: null });
    assert.deepEqual(stateOf([dismissed, run({ key: "k2" })], ["g"]), { state: "green", coverage: "whole" });
    assert.deepEqual(stateOf([dismissed, run({ key: "k2", ...CLASS_FIELDS.red })], ["g"]), { state: "red", coverage: null });
    for (const fields of [{ cut: false }, { exit: "ok" }]) assert.equal(stateOf([{ ...dismissed, ...fields }], ["g"]).state, "stale", JSON.stringify(fields));
  });
  test("only a failed run with no test result can be dismissed", () => {
    const can = (fields) => isDismissable(run(fields));
    assert.equal(can(CLASS_FIELDS.redExit), true);
    for (const fields of [CLASS_FIELDS.red, CLASS_FIELDS.green, CLASS_FIELDS.none, CLASS_FIELDS.cut, { ...CLASS_FIELDS.cut, failing: true }, { ...CLASS_FIELDS.redExit, passed: 3 }, { ...CLASS_FIELDS.redExit, failed: 1 }]) assert.equal(can(fields), false, JSON.stringify(fields));
  });
  test("a dismissal without a reason, or of a run with a test result, does not count", () => {
    for (const fields of [{ ...CLASS_FIELDS.red, ...DISMISSED }, { ...CLASS_FIELDS.cut, failing: true, ...DISMISSED }, { ...CLASS_FIELDS.redExit, dismissed: true }, { ...CLASS_FIELDS.redExit, dismissed: { at: "x" } }])
      assert.equal(stateOf([run(fields)], ["g"]).state, "red", JSON.stringify(fields));
  });
  test("a dismissed run clears no red run, and the next run of its step replaces it", () => {
    const dismissed = run({ ...CLASS_FIELDS.redExit, ...DISMISSED });
    const red = run({ key: "K", ...CLASS_FIELDS.red });
    assert.deepEqual(fold(new Map([["K", red]]), { ...dismissed, cut: false }).cleared, []);
    for (const fields of [CLASS_FIELDS.red, CLASS_FIELDS.redExit]) {
      const next = fold(new Map([["k", dismissed]]), run(fields)).runs.get("k");
      assert.deepEqual([isRed(next), isDismissable(next)], [true, fields === CLASS_FIELDS.redExit]);
    }
  });
  test("a failure with no test result does not hide the red result of its step", () => {
    const hidden = run(CLASS_FIELDS.redExit);
    for (const old of [CLASS_FIELDS.red, { ...CLASS_FIELDS.cut, failing: true }]) {
      const { runs } = foldAll(new Map([["k", run(old)]]), [hidden, hidden]);
      assert.deepEqual([isRed(runs.get("k")), isDismissable(runs.get("k"))], [true, false], JSON.stringify(old));
    }
    for (const list of [[run(CLASS_FIELDS.green), hidden], [run(CLASS_FIELDS.green), hidden, hidden]]) {
      const { runs } = foldAll(new Map([["k", run(CLASS_FIELDS.red)]]), list);
      assert.equal(isDismissable(runs.get("k")), true, String(list.length));
    }
  });
});

/** One real cell for each relation, through each record: the wiring of recordTestRun and recordStagedRun. */
const RECORDS = {
  working: {
    file: ".git/shark-health/tests.json",
    record: (dir, command, [output, exit]) => recordTestRun(dir, command, output, { exit }),
    runsOf: (text) => JSON.parse(text).runs,
  },
  staged: {
    file: ".git/shark-health/staged-tests.json",
    record: (dir, command, [output, exit]) => {
      const project = loadProject(dir);
      return recordStagedRun(project, { code: stagedFingerprint(project), command, output, exit: exit === "ok" ? 0 : 1, dir });
    },
    runsOf: (text) => Object.values(JSON.parse(text))[0].runs,
  },
};

describe("the verdict of the shown test run", () => {
  const rows = [
    ["a failed count is red", { failed: 1 }, "green", "whole", "red"],
    ["a failing run is red", { failing: true }, "green", "whole", "red"],
    ["a stale state is old", { failed: 0 }, "stale", null, "old"],
    ["a cut run with a failed exit is old", { cut: true, exit: "failed" }, "green", "whole", "old"],
    ["a green run of some tests is partial", { failed: 0 }, "green", "partial", "partial"],
    ["a green run of the whole is green", { failed: 0 }, "green", "whole", "green"],
    ["a cut run with an ok exit is not old", { cut: true, exit: "ok" }, "green", "whole", "green"],
    ["red wins over old", { failed: 2 }, "stale", null, "red"],
    ["old wins over partial", { failed: 0 }, "stale", "partial", "old"],
    ["a run with no state and no counts is green", {}, undefined, undefined, "green"],
  ];
  for (const [name, run, state, coverage, verdict] of rows) test(name, () => assert.equal(verdictOf(run, state, coverage), verdict));
});

describe("R0 the record of each kind runs the same fold", () => {
  for (const [name, { file, record, runsOf }] of Object.entries(RECORDS)) {
    describe(`the ${name} record`, () => {
      const dir = repo();
      const path = join(dir, file);
      const runs = () => (existsSync(path) ? runsOf(readFileSync(path, "utf8")) : {});
      const token = (command) => {
        const run = Object.entries(runs()).find(([key]) => keyText(key) === command)?.[1];
        return run ? classOf(run) : "-";
      };

      for (const [oldClass, newClass] of [["red", "green"], ["redExit", "green"], ["green", "red"]]) {
        test(`${oldClass} known, then ${newClass}: a cell for each relation`, () => {
          const old = OLD_COMMAND.known;
          rmSync(path, { force: true });
          record(dir, old, OUTPUTS[oldClass]);
          const snapshot = readFileSync(path, "utf8");
          const cells = COLUMNS.map((relation) => {
            writeFileSync(path, snapshot);
            const command = RELATIONS[relation](old);
            record(dir, command, OUTPUTS[newClass]);
            return command === old ? token(old) : `${token(old)}+${token(command)}`;
          });
          assert.deepEqual(cells, TABLE[`${oldClass} known`][newClass]);
        });
      }

      test("a run that only lists tests removes the red run of its own text and clears no other", () => {
        rmSync(path, { force: true });
        record(dir, "pytest --collect-only a/b", OUTPUTS.redExit);
        record(dir, "pytest --collect-only a/b", OUTPUTS.green);
        assert.deepEqual(runs(), {});
        record(dir, "pytest a/b", OUTPUTS.red);
        record(dir, "pytest --collect-only a/b", OUTPUTS.green);
        assert.deepEqual(Object.keys(runs()).map(keyText), ["pytest a/b"]);
      });
    });
  }
});

// Bench go-gin-p3, 2026-12-05 (T-20261205-2233, D-20261205-2699): the gate runner recorded the step green; the same
// command then ran the step again with no result that the kit can read, and that run became the shown run.
describe("a run that says nothing after a green run of the same code", () => {
  const shown = (dir) => {
    const { runs: _runs, ...top } = JSON.parse(readFileSync(join(dir, ".git/shark-health/tests.json"), "utf8"));
    return top;
  };
  test("does not replace the green run that covers it, also with another text of the same step", () => {
    const dir = repo();
    recordTestRun(dir, "pytest 'a/b'", GREEN, { exit: "ok" });
    recordTestRun(dir, "pytest a/b; echo done", "", { exit: "ok" });
    assert.deepEqual([shown(dir).passed, shown(dir).cut], [3, undefined]);
  });
  test("a red run, or a run of other paths, still replaces it", () => {
    const dir = repo();
    recordTestRun(dir, "pytest 'a/b'", GREEN, { exit: "ok" });
    recordTestRun(dir, "pytest a; echo done", "", { exit: "ok" });
    assert.equal(shown(dir).cut, true, "pytest a is wider than a/b");
    recordTestRun(dir, "pytest 'a/b'", GREEN, { exit: "ok" });
    recordTestRun(dir, "pytest a/b; echo done", "==== 1 failed in 0.10s ====\n", { exit: "ok" });
    assert.equal(shown(dir).failed, 1);
  });
});
