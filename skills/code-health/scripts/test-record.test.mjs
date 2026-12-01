import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { recordTestRun } from "./health.mjs";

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

const RECORD = ".git/shark-health/tests.json";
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
    cut: ["cut", "green+cut", "green+cut", "green+cut", "green+cut", "green+cut"],
  },
  "none known": {
    red: ["red", "none+red", "none+red", "none+red", "none+red", "none+red"],
    green: ["green", "none+green", "none+green", "none+green", "none+green", "none+green"],
    cut: ["cut", "none+cut", "none+cut", "none+cut", "none+cut", "none+cut"],
  },
  "cut known": {
    red: ["red", "cut+red", "cut+red", "cut+red", "cut+red", "cut+red"],
    green: ["green", "cut+green", "cut+green", "cut+green", "cut+green", "cut+green"],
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

const recorded = (dir) => (existsSync(join(dir, RECORD)) ? JSON.parse(readFileSync(join(dir, RECORD), "utf8")).runs : {});

/** The record after the old run alone; each relation starts from a copy of it. */
function afterOld(dir, oldCommand, oldClass) {
  rmSync(join(dir, RECORD), { force: true });
  recordTestRun(dir, oldCommand, OUTPUTS[oldClass][0], { exit: OUTPUTS[oldClass][1] });
  return readFileSync(join(dir, RECORD), "utf8");
}

function cellOf(dir, snapshot, oldCommand, newCommand, newClass) {
  writeFileSync(join(dir, RECORD), snapshot);
  recordTestRun(dir, newCommand, OUTPUTS[newClass][0], { exit: OUTPUTS[newClass][1] });
  const runs = Object.entries(recorded(dir));
  const find = (command) => runs.find(([key]) => key.split("|").slice(1).join("|") === command)?.[1];
  const token = (command) => (find(command) ? classOf(find(command)) : "-");
  return newCommand === oldCommand ? token(oldCommand) : `${token(oldCommand)}+${token(newCommand)}`;
}

describe("R0 fold table: every old entry, relation and new run", () => {
  const dir = repo();
  for (const [entry, rows] of Object.entries(TABLE)) {
    const [oldClass, kind] = entry.split(" ");
    test(`${entry}`, () => {
      const old = OLD_COMMAND[kind];
      const snapshot = afterOld(dir, old, oldClass);
      for (const [newClass, expected] of Object.entries(rows)) {
        const cells = COLUMNS.map((relation) => cellOf(dir, snapshot, old, RELATIONS[relation](old), newClass));
        assert.deepEqual(cells, expected, `${entry} then ${newClass}: ${COLUMNS.join(", ")}`);
      }
    });
  }

  test("a run that only lists tests removes the red run of its own text and clears no other", () => {
    const own = repo();
    recordTestRun(own, "pytest --collect-only a/b", "x\n", { exit: "failed" });
    recordTestRun(own, "pytest --collect-only a/b", GREEN, { exit: "ok" });
    assert.deepEqual(recorded(own), {});
    recordTestRun(own, "pytest a/b", OUTPUTS.red[0], { exit: "failed" });
    recordTestRun(own, "pytest --collect-only a/b", GREEN, { exit: "ok" });
    assert.deepEqual(Object.keys(recorded(own)).map((key) => key.split("|")[1]), ["pytest a/b"]);
  });
});
