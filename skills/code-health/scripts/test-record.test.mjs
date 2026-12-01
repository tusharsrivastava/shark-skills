import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { loadProject, recordStagedRun, recordTestRun, stagedFingerprint } from "./health.mjs";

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

const keyText = (key) => key.split("|").slice(1).join("|");

/** The two records: where each one is stored, how a run goes in, and the runs that it holds. The staged exit code is always known, so it has no `cut` run. */
const RECORDS = {
  working: {
    file: ".git/shark-health/tests.json",
    classes: Object.keys(OUTPUTS),
    record: (dir, command, [output, exit]) => recordTestRun(dir, command, output, { exit }),
    runsOf: (text) => JSON.parse(text).runs,
  },
  staged: {
    file: ".git/shark-health/staged-tests.json",
    classes: ["red", "redExit", "green", "none"],
    record: (dir, command, [output, exit]) => {
      const project = loadProject(dir);
      return recordStagedRun(project, { code: stagedFingerprint(project), command, output, exit: exit === "ok" ? 0 : 1, dir });
    },
    runsOf: (text) => Object.values(JSON.parse(text))[0].runs,
  },
};

describe("R0 fold table: every old entry, relation and new run", () => {
  for (const [name, { file, classes, record, runsOf }] of Object.entries(RECORDS)) {
    describe(`the ${name} record`, () => {
      const dir = repo();
      const path = join(dir, file);
      const runs = () => (existsSync(path) ? runsOf(readFileSync(path, "utf8")) : {});

      const cellOf = (snapshot, oldCommand, newCommand, newClass) => {
        writeFileSync(path, snapshot);
        record(dir, newCommand, OUTPUTS[newClass]);
        const held = Object.entries(runs());
        const token = (command) => {
          const run = held.find(([key]) => keyText(key) === command)?.[1];
          return run ? classOf(run) : "-";
        };
        return newCommand === oldCommand ? token(oldCommand) : `${token(oldCommand)}+${token(newCommand)}`;
      };

      for (const [entry, rows] of Object.entries(TABLE)) {
        const [oldClass, kind] = entry.split(" ");
        if (!classes.includes(oldClass)) continue;
        test(entry, () => {
          const old = OLD_COMMAND[kind];
          rmSync(path, { force: true });
          record(dir, old, OUTPUTS[oldClass]);
          const snapshot = readFileSync(path, "utf8");
          for (const [newClass, expected] of Object.entries(rows).filter(([newClass]) => classes.includes(newClass))) {
            const cells = COLUMNS.map((relation) => cellOf(snapshot, old, RELATIONS[relation](old), newClass));
            assert.deepEqual(cells, expected, `${entry} then ${newClass}: ${COLUMNS.join(", ")}`);
          }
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
