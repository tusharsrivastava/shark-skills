import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { foldTasks, handoffFacts, releaseOf, TASKS_STORE, touchedTasks } from "../../code-health/scripts/health.mjs";

// Owner decision D-20261202-e9eb: the Next, Queue and Backlog items live in one append-only JSONL store, written only by
// this script, with the paths that finish each item, so the commit gate can tell which open items a commit touches.

const SCRIPT = fileURLToPath(new URL("./tasks.mjs", import.meta.url));
const dirs = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

function repo() {
  const dir = mkdtempSync(join(tmpdir(), "tasks-"));
  dirs.push(dir);
  execFileSync("git", ["init", "-q"], { cwd: dir });
  return dir;
}
const run = (cwd, ...args) => spawnSync("node", [SCRIPT, ...args], { cwd, encoding: "utf8" });
const ok = (cwd, ...args) => {
  const r = run(cwd, ...args);
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};
const openIn = (cwd, list) => JSON.parse(ok(cwd, "list", "--open", "--json")).filter((t) => t.list === list);

describe("the task store", () => {
  test("add to Next, Queue and Backlog: each gets an id, and list shows the open items in their order", () => {
    const cwd = repo();
    const a = ok(cwd, "add", "--list", "next", "--title", "Record the demo GIF", "--path", "assets/demo.gif", "--ref", "D-20261201-e05b");
    const b = ok(cwd, "add", "--list", "next", "--title", "Merge PR 10");
    const q = ok(cwd, "add", "--list", "queue", "--title", "Hidden question row", "--detail", "row 1 drops when the pane is one row short", "--path", "mods/shark-overdrive/src/views/board/");
    assert.match(a, /^T-\d{8}-[0-9a-f]{4}$/);
    assert.deepEqual(openIn(cwd, "next").map((t) => t.id), [a, b]);
    assert.deepEqual(openIn(cwd, "next")[0], { id: a, list: "next", title: "Record the demo GIF", paths: ["assets/demo.gif"], refs: ["D-20261201-e05b"], status: "open", at: openIn(cwd, "next")[0].at });
    assert.deepEqual(openIn(cwd, "queue").map((t) => [t.id, t.detail]), [[q, "row 1 drops when the pane is one row short"]]);
    assert.equal(readFileSync(join(cwd, ".gitattributes"), "utf8").includes(`${TASKS_STORE} merge=union`), true);
  });

  // D-20261203-e2ee: the LLM judges whether an open item is a missing feature of the release; the owner can override.
  test("judge: the model's judgement with a reason, and the owner's judgement wins in either order", () => {
    const cwd = repo();
    const id = ok(cwd, "add", "--list", "backlog", "--title", "Lofi player");
    assert.equal(run(cwd, "judge", id, "--release", "blocks").status, 2, "a reason is needed");
    assert.equal(run(cwd, "judge", id, "--release", "soon", "--reason", "x").status, 2, "blocks or later only");
    ok(cwd, "judge", id, "--release", "blocks", "--reason", "the README promises it");
    assert.equal(releaseOf(openIn(cwd, "backlog")[0]), "blocks");
    ok(cwd, "judge", id, "--release", "later", "--reason", "not for 0.4.0", "--by", "owner");
    ok(cwd, "judge", id, "--release", "blocks", "--reason", "the model again");
    const item = openIn(cwd, "backlog")[0];
    assert.equal(releaseOf(item), "later");
    assert.deepEqual([item.judged.owner.reason, item.judged.model.reason], ["not for 0.4.0", "the model again"]);
    assert.equal(releaseOf({ id: "x" }), null, "not judged");
  });

  test("a Queue item needs its failure (--detail); a path is kept relative, without ./ and a :line", () => {
    const cwd = repo();
    const r = run(cwd, "add", "--list", "queue", "--title", "No failure");
    assert.equal(r.status, 2);
    assert.match(r.stderr, /--detail is required for a queue item/);
    const id = ok(cwd, "add", "--list", "backlog", "--title", "Fuzz", "--path", "./skills/code-health/scripts/shell.mjs:294");
    assert.deepEqual(openIn(cwd, "backlog").find((t) => t.id === id).paths, ["skills/code-health/scripts/shell.mjs"]);
    assert.equal(run(cwd, "add", "--list", "later", "--title", "x").status, 2);
  });

  test("close needs a reason and keeps the commit; a closed item leaves the open list and cannot close again", () => {
    const cwd = repo();
    const id = ok(cwd, "add", "--list", "next", "--title", "Record the demo GIF");
    assert.equal(run(cwd, "close", id).status, 2);
    ok(cwd, "close", id, "--reason", "recorded", "--commit", "4b26595");
    assert.deepEqual(openIn(cwd, "next"), []);
    const all = JSON.parse(ok(cwd, "list", "--json"));
    assert.deepEqual([all[0].status, all[0].reason, all[0].commit], ["closed", "recorded", "4b26595"]);
    assert.equal(run(cwd, "close", id, "--reason", "again").status, 2);
    assert.equal(run(cwd, "close", "T-20990101-ffff", "--reason", "x").status, 2);
  });

  test("drop, move (with --top) and edit", () => {
    const cwd = repo();
    const a = ok(cwd, "add", "--list", "backlog", "--title", "Wish A");
    const b = ok(cwd, "add", "--list", "next", "--title", "First");
    ok(cwd, "move", a, "--list", "next", "--top");
    assert.deepEqual(openIn(cwd, "next").map((t) => t.id), [a, b]);
    ok(cwd, "edit", b, "--title", "First, renamed", "--path", "README.md");
    assert.deepEqual([openIn(cwd, "next")[1].title, openIn(cwd, "next")[1].paths], ["First, renamed", ["README.md"]]);
    ok(cwd, "drop", a, "--reason", "the owner dropped it");
    assert.deepEqual(openIn(cwd, "next").map((t) => t.id), [b]);
  });

  // D-20261216-56cc: work on an item starts with `start`, so a started Backlog item no longer stays in Backlog until close.
  test("start moves a Backlog item to the top of Next as started; a second start writes nothing", () => {
    const cwd = repo();
    const b = ok(cwd, "add", "--list", "next", "--title", "First");
    const a = ok(cwd, "add", "--list", "backlog", "--title", "Wish A");
    ok(cwd, "start", a);
    assert.deepEqual(openIn(cwd, "backlog"), []);
    assert.deepEqual(openIn(cwd, "next").map((t) => [t.id, typeof t.started?.at]), [[a, "string"], [b, "undefined"]]);
    const lines = readFileSync(join(cwd, TASKS_STORE), "utf8").split("\n").filter(Boolean).length;
    ok(cwd, "start", a);
    assert.equal(readFileSync(join(cwd, TASKS_STORE), "utf8").split("\n").filter(Boolean).length, lines);
    assert.match(ok(cwd, "list", "--open"), new RegExp(`${a}  next     started  Wish A`));
    assert.match(ok(cwd, "render"), /1\. \*\*Wish A\*\* \(started\) `T-/);
  });

  test("stop needs a reason and a started item; the item stays in Next, not started", () => {
    const cwd = repo();
    const a = ok(cwd, "add", "--list", "backlog", "--title", "Wish A");
    assert.equal(run(cwd, "stop", a, "--reason", "paused").status, 2, "not started");
    ok(cwd, "start", a);
    assert.equal(run(cwd, "stop", a).status, 2, "a reason is needed");
    ok(cwd, "stop", a, "--reason", "paused for the release");
    assert.deepEqual(openIn(cwd, "next").map((t) => [t.id, t.started]), [[a, undefined]]);
  });

  test("close of an item that was never started records the start first", () => {
    const cwd = repo();
    const a = ok(cwd, "add", "--list", "backlog", "--title", "Wish A");
    ok(cwd, "close", a, "--reason", "built");
    const item = JSON.parse(ok(cwd, "list", "--json"))[0];
    assert.deepEqual([item.status, item.list, typeof item.started?.at], ["closed", "next", "string"]);
  });

  test("handoffFacts gives each open item with its id and its started state", () => {
    const cwd = repo();
    const a = ok(cwd, "add", "--list", "backlog", "--title", "Wish A", "--detail", "the wish");
    const b = ok(cwd, "add", "--list", "backlog", "--title", "Wish B");
    ok(cwd, "start", a);
    const facts = handoffFacts({ root: cwd, text: "" });
    assert.deepEqual([facts.next, facts.backlog], [["Wish A: the wish"], ["Wish B"]]);
    assert.deepEqual(facts.items, { next: [{ id: a, text: "Wish A: the wish", started: true }], queue: [], backlog: [{ id: b, text: "Wish B", started: false }] });
  });

  test("render gives Markdown sections for people, with the open items only", () => {
    const cwd = repo();
    ok(cwd, "add", "--list", "next", "--title", "Ship it", "--path", "README.md");
    ok(cwd, "add", "--list", "queue", "--title", "Bug", "--detail", "it fails");
    const text = ok(cwd, "render");
    assert.match(text, /## Next\n\n1\. \*\*Ship it\*\* \(`README\.md`\) `T-/);
    assert.match(text, /## Queue\n\n1\. \*\*Bug\*\*: it fails `T-/);
    assert.match(text, /## Backlog\n\nNone\./);
  });
});

describe("the fold", () => {
  test("a repeated line (a union merge) counts once, a broken line is skipped, an event for an unknown id is ignored", () => {
    const add = JSON.stringify({ v: 1, at: "2026-12-03T00:00:00Z", id: "T-20261203-aaaa", op: "add", list: "next", title: "A" });
    const close = JSON.stringify({ v: 1, at: "2026-12-03T01:00:00Z", id: "T-20261203-bbbb", op: "close", reason: "x" });
    const { tasks, broken } = foldTasks([add, add, "{not json", close, ""].join("\n"));
    assert.deepEqual(tasks.map((t) => [t.id, t.status]), [["T-20261203-aaaa", "open"]]);
    assert.deepEqual(broken, [3]);
  });

  test("a store that a merge appended to keeps the items of both sides", () => {
    const cwd = repo();
    ok(cwd, "add", "--list", "next", "--title", "Ours");
    appendFileSync(join(cwd, TASKS_STORE), `${JSON.stringify({ v: 1, at: "2026-12-03T00:00:00Z", id: "T-20261203-cccc", op: "add", list: "next", title: "Theirs" })}\n`);
    assert.deepEqual(openIn(cwd, "next").map((t) => t.title), ["Ours", "Theirs"]);
  });
});

describe("touchedTasks", () => {
  const tasks = foldTasks(
    [
      { id: "T-1", op: "add", list: "next", title: "GIF", paths: ["assets/demo.gif"], refs: ["D-20261201-e05b"] },
      { id: "T-2", op: "add", list: "queue", title: "Row", detail: "f", paths: ["mods/shark-overdrive/src/views/board"] },
      { id: "T-3", op: "add", list: "backlog", title: "No paths" },
      { id: "T-4", op: "add", list: "next", title: "Closed", paths: ["README.md"] },
      { id: "T-4", op: "close", reason: "done" },
    ]
      .map((e) => JSON.stringify({ v: 1, at: "2026-12-03T00:00:00Z", ...e }))
      .join("\n"),
  ).tasks;

  test("an open item whose path is a committed file, or a folder of one; with the files that matched", () => {
    const hit = touchedTasks(tasks, ["assets/demo.gif", "mods/shark-overdrive/src/views/board/project.tsx", "README.md"], "");
    assert.deepEqual(hit.map((t) => [t.id, t.why]), [
      ["T-1", ["assets/demo.gif"]],
      ["T-2", ["mods/shark-overdrive/src/views/board/project.tsx"]],
    ]);
  });

  test("an open item whose decision id is in the added lines of the commit", () => {
    assert.deepEqual(touchedTasks(tasks, [".shark/decisions.jsonl"], '+{"id":"D-20261201-e05b","op":"answer"}').map((t) => [t.id, t.why]), [["T-1", ["D-20261201-e05b"]]]);
  });

  test("a path that only starts with the same letters, or an item with no paths: no match", () => {
    assert.deepEqual(touchedTasks(tasks, ["assets/demo.gif.bak", "mods/shark-overdrive/src/views/boardroom.ts"], ""), []);
  });
});
