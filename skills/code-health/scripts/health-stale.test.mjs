import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { SCRIPT, git, NO_BREAKS, rows, ARCH_OK, repo, write, SAFE, UNSAFE, dimOf, withCrash } from "./health.fixture.mjs";
import { handoffFacts, loadProject, main } from "./health.mjs";

describe("handoff", () => {
  const queuedIn = (list) => {
    const dir = repo({ "a.py": SAFE, "HANDOFF.md": `# H\n\n## Queue\n\n${list}` });
    return handoffFacts(loadProject(dir)).queued;
  };

  test("Next items and the Queue size of the handoff file; null without one", () => {
    const dir = repo({ "a.py": SAFE });
    assert.equal(handoffFacts(loadProject(dir)), null);
    write(dir, { "HANDOFF.md": "# Handoff\n\n## Next\n\n1. **Fix** the `split`\n2. Ship it\n\n## Queue\n\n- a\n- b\n- c\n" });
    assert.deepEqual(handoffFacts(loadProject(dir)), { path: "HANDOFF.md", next: ["Fix the split", "Ship it"], queue: 3, queued: ["a", "b", "c"], backlog: [] });
    const out = spawnSync("node", [SCRIPT, "handoff", "--json"], { cwd: dir, encoding: "utf8" });
    assert.deepEqual(JSON.parse(out.stdout).handoff, { path: "HANDOFF.md", next: ["Fix the split", "Ship it"], queue: 3, queued: ["a", "b", "c"], backlog: [] });
  });

  test("the task store, when it has items, gives the open Next, Queue and Backlog items (D-20261202-e9eb)", () => {
    const event = (e) => JSON.stringify({ v: 1, at: "2026-12-03T00:00:00Z", ...e });
    const store = [
      event({ id: "T-1", op: "add", list: "next", title: "New" }),
      event({ id: "T-2", op: "add", list: "queue", title: "Bug", detail: "it fails" }),
      event({ id: "T-3", op: "add", list: "backlog", title: "Wish" }),
      event({ id: "T-4", op: "add", list: "next", title: "Done" }),
      event({ id: "T-4", op: "close", reason: "shipped" }),
    ].join("\n");
    const dir = repo({ "a.py": SAFE, "HANDOFF.md": "# H\n\n## Next\n\n1. Old\n", ".shark/tasks.jsonl": `${store}\n` });
    const items = { next: [{ id: "T-1", text: "New", started: false }], queue: [{ id: "T-2", text: "Bug: it fails", started: false }], backlog: [{ id: "T-3", text: "Wish", started: false }] };
    assert.deepEqual(handoffFacts(loadProject(dir)), { path: "HANDOFF.md", next: ["New"], queue: 1, queued: ["Bug: it fails"], backlog: ["Wish"], items });
    rmSync(join(dir, "HANDOFF.md"));
    assert.equal(handoffFacts(loadProject(dir)).path, ".shark/tasks.jsonl");
  });

  test("only top-level list items count", () => {
    const dir = repo({ "a.py": SAFE });
    write(dir, { "HANDOFF.md": "# H\n\n## Next\n\n1. x\n   - y\n\n## Queue\n\n- **one** the failure\n  - detail a\n  - detail b\n1. two\n   - sub\n     - deeper\n" });
    const facts = handoffFacts(loadProject(dir));
    assert.deepEqual([facts.next, facts.queued, facts.queue], [["x"], ["one the failure", "two"], 2]);
    assert.deepEqual(queuedIn("- a\n  - sub\n- b\n"), ["a", "b"]);
    assert.deepEqual(queuedIn("1. a\n   - sub\n2. b\n"), ["a", "b"]);
    assert.deepEqual(queuedIn("    - code\n"), []);
  });

  test("the top-level items of a list at two indents, with each mark", () => {
    assert.deepEqual(queuedIn(" - a\n- b\n"), ["a", "b"]);
    assert.deepEqual(queuedIn(" 9. a\n10. b\n"), ["a", "b"]);
    assert.deepEqual(queuedIn("   - a\n  - b\n"), ["a", "b"]);
    assert.deepEqual(queuedIn("- a\u2028x\n- b\n"), ["a\u2028x", "b"]);
    assert.deepEqual(queuedIn("* a\n+ b\n- c\n2) d\n"), ["a", "b", "c", "d"]);
    assert.deepEqual(queuedIn("-\ta\n-      b\n  - sub\n"), ["a", "b"]);
  });

  test("a handoff file with CRLF line ends keeps its items, and its Queue costs points", () => {
    const dir = repo({ "a.py": SAFE, ".gitignore": "HANDOFF.md\n", ...ARCH_OK });
    write(dir, { "HANDOFF.md": "# H\n\n## Next\n\n1. n\n\n## Queue\n\n- **a** fails\n- b fails\n\n## Backlog\n\n- c\n".replaceAll("\n", "\r\n") });
    const facts = handoffFacts(loadProject(dir));
    assert.deepEqual([facts.next, facts.queued, facts.queue, facts.backlog], [["n"], ["a fails", "b fails"], 2, ["c"]]);
    assert.equal(dimOf(main(["grade", "--force"], dir).grade, "known issues").score, 90);
  });

  test("a handoff file without a Backlog", () => {
    const dir = repo({ "a.py": SAFE });
    write(dir, { "HANDOFF.md": "# H\n\n## Queue\n\n- a\n" });
    assert.deepEqual(handoffFacts(loadProject(dir)).backlog, []);
    rmSync(join(dir, "HANDOFF.md"));
    assert.equal(handoffFacts(loadProject(dir)), null);
  });

  test("the Backlog never lowers the grade", () => {
    const known = (text) => {
      const dir = repo({ "a.py": SAFE, ".gitignore": "HANDOFF.md\n", ...ARCH_OK });
      write(dir, { "HANDOFF.md": text });
      const g = main(["grade", "--force"], dir).grade;
      return { facts: handoffFacts(loadProject(dir)), grade: g.overall.grade, issues: dimOf(g, "known issues") };
    };
    const without = known("# H\n\n## Queue\n\n- **A defect** it fails\n");
    const withIt = known("# H\n\n## Queue\n\n- **A defect** it fails\n\n## Backlog\n\n- **A feature** the wish\n- **Another** wish\n");
    assert.deepEqual(withIt.facts.backlog, ["A feature the wish", "Another wish"]);
    assert.deepEqual([withIt.facts.queue, withIt.facts.queued], [without.facts.queue, without.facts.queued]);
    assert.deepEqual([withIt.grade, withIt.issues], [without.grade, without.issues]);
  });

  test("overall.limitedByNames names the limiting dimensions, also in a cached grade and the last grade", () => {
    const dir = repo({ "a.py": SAFE, ".gitignore": "HANDOFF.md\n", ...ARCH_OK });
    write(dir, { "HANDOFF.md": `# H\n\n## Queue\n\n${"- a defect\n".repeat(6)}` });
    const fresh = main(["grade", "--force"], dir).grade;
    assert.deepEqual([fresh.overall.limitedBy, fresh.overall.limitedByNames], [["known issues C-"], ["known issues"]]);
    const cached = main(["grade"], dir).grade;
    assert.deepEqual([cached.cached, cached.overall.limitedByNames], [true, ["known issues"]]);
    assert.deepEqual(main(["grade", "--cached"], dir).grade.overall.limitedByNames, ["known issues"]);
  });

  test("a grade without a limit has no limitedByNames", () => {
    const dir = repo({ "a.py": SAFE, ...ARCH_OK });
    assert.equal("limitedByNames" in main(["grade", "--force"], dir).grade.overall, false);
  });
});

// Owner decision of 2026-11-30: a review is stale when its inputs changed, and stale is computed, never marked.
describe("review: what is stale", () => {
  const status = (dir, base = "HEAD") => main(["review", "--status", "--base", base], dir);
  const changedRepo = (text = SAFE + "# ok\n") => {
    const dir = repo({ "src/q.py": SAFE, "src/r.py": SAFE, "README.md": "x\n" });
    write(dir, { "src/q.py": text });
    return dir;
  };

  test("a changed file is stale until a review; the status runs no analyzer", () => {
    const dir = changedRepo();
    process.env.FAKE_SAST_CRASH = "1";
    try {
      assert.deepEqual(status(dir).review.stale, ["src/q.py"]);
    } finally {
      delete process.env.FAKE_SAST_CRASH;
    }
    assert.equal(main(["review"], dir).code, 0);
    assert.deepEqual(status(dir).review.stale, []);
    write(dir, { "src/q.py": SAFE + "# again\n" });
    assert.deepEqual(status(dir).review.stale, ["src/q.py"]);
  });

  test("a file that is not source, and a touch without an edit, make nothing stale", () => {
    const dir = changedRepo();
    main(["review"], dir);
    write(dir, { "README.md": "y\n", "src/q.py": SAFE + "# ok\n" });
    assert.deepEqual(status(dir).review.stale, []);
  });

  // D-20261201-0bd7: no cross-file staleness. Round 2 F4: a source folder in a row made each reviewed file stale.
  test("a source folder in a row is not a tool input", () => {
    const dir = repo({ "src/q.py": SAFE, "src/r.py": SAFE, ...rows(`| \`arch:check\` | \`${NO_BREAKS}; true src\` | |\n`) });
    write(dir, { "src/q.py": SAFE + "# a\n", "src/r.py": SAFE + "# b\n" });
    assert.equal(main(["review"], dir).code, 0);
    write(dir, { "src/r.py": SAFE + "# c\n" });
    assert.deepEqual(status(dir).review.stale, ["src/r.py"]);
  });

  test("a commit of reviewed work keeps it reviewed", () => {
    const dir = changedRepo();
    const base = git(dir, "rev-parse", "HEAD");
    main(["review", "--base", base], dir);
    git(dir, "commit", "-qam", "work");
    assert.deepEqual(status(dir, base).review.stale, []);
  });

  test("the findings of the last review stay open until they are fixed or accepted", () => {
    const dir = changedRepo(UNSAFE);
    const r = main(["review"], dir);
    assert.equal(r.code, 1);
    assert.match(r.text, /sql-string-concat/);
    const s = status(dir);
    assert.deepEqual([s.code, s.findings.length, s.findings[0].file, s.review.stale], [1, 1, "src/q.py", []]);
    main(["baseline", "allow", r.findings[0].fp, "--reason", "test"], dir);
    assert.deepEqual(status(dir).review.stale, ["src/q.py"], "an accepted finding is an input: the review runs again");
    assert.equal(main(["review"], dir).code, 0);
    assert.equal(status(dir).findings.length, 0);
  });

  test("a second review analyzes only the file edited since the first, and still reports the findings of the other", () => {
    const dir = changedRepo(UNSAFE);
    write(dir, { "src/r.py": SAFE + "# ok\n" });
    const first = main(["review"], dir);
    assert.deepEqual([...first.analyzed].sort(), ["src/q.py", "src/r.py"]);
    write(dir, { "src/r.py": SAFE + "# edited\n" });
    const second = main(["review"], dir);
    assert.deepEqual(second.analyzed, ["src/r.py"]);
    assert.deepEqual([second.code, second.findings.map((f) => f.file)], [1, ["src/q.py"]]);
    assert.match(second.text, /sql-string-concat/);
    assert.deepEqual(status(dir).review.stale, []);
    assert.deepEqual(main(["review"], dir).analyzed, [], "nothing edited: nothing analyzed, the finding stays");
  });

  test("a review against a newer base does not stand for an older base; an older one stands for a newer", () => {
    const dir = changedRepo(UNSAFE);
    const first = git(dir, "rev-parse", "HEAD");
    git(dir, "commit", "-qam", "unsafe");
    write(dir, { "src/q.py": UNSAFE + "# later\n" });
    assert.equal(main(["review", "--base", "HEAD"], dir).code, 0, "the finding is older than HEAD");
    assert.deepEqual(status(dir, first).review.stale, ["src/q.py"]);
    assert.equal(main(["review", "--base", first], dir).code, 1);
    assert.deepEqual(status(dir, "HEAD").review.stale, []);
  });

  // Seen 2026-11-30: a second session's rescan (base HEAD) replaced the record of the review since an older commit.
  test("a later review against a newer base keeps the record, and the findings, of the older base", () => {
    const dir = changedRepo(UNSAFE);
    const first = git(dir, "rev-parse", "HEAD");
    git(dir, "commit", "-qam", "unsafe");
    write(dir, { "src/q.py": UNSAFE + "# later\n" });
    assert.equal(main(["review", "--base", first], dir).code, 1);
    assert.equal(main(["review", "--base", "HEAD"], dir).code, 0);
    const s = status(dir, first);
    assert.deepEqual([s.review.stale, s.findings.length], [[], 1]);
  });

  // Eval regression of 2026-11-30: the stop review told the model what to do with its result; the review command did not.
  test("the output says what to do: fix or accept each finding; say not verified; nothing after a clean review", () => {
    const clean = changedRepo();
    assert.doesNotMatch(main(["review"], clean).text, /Fix each finding|in your report/);
    assert.match(withCrash(() => main(["review"], changedRepo())).text, /Write "code-health: not verified \(<reason>\)" in your report, in these words, then finish\./);
    const dir = changedRepo(UNSAFE);
    const r = main(["review"], dir);
    assert.match(r.text, /Fix each finding, or accept it on purpose with `node "[^"]+health\.mjs" baseline allow <id> --reason "<why>"`/);
    assert.match(r.text, /If the user gave this exact code, do not change it: name the open finding in your report and ask\./);
    assert.match(r.text, /name each accepted finding in your report/);
    assert.doesNotMatch(main(["diff"], dir).text, /Fix each finding/, "only the review ends the work");
  });

  test("a failed analyzer leaves the files stale and says not verified", () => {
    const dir = changedRepo();
    const r = withCrash(() => main(["review"], dir));
    assert.ok(r.notVerified.length > 0);
    assert.deepEqual(status(dir).review.stale, ["src/q.py"]);
  });

  test("a changed row or budget makes the review stale; a missing arch:check row does not block it", () => {
    const dir = changedRepo();
    main(["review"], dir);
    write(dir, rows());
    assert.deepEqual(status(dir).review.stale, ["src/q.py"]);
  });

  test("each run is in the event log, with the digest", () => {
    const dir = changedRepo(UNSAFE);
    main(["review"], dir);
    const log = readFileSync(join(dir, ".git/shark-health/events.log"), "utf8");
    assert.match(log, /"kind":"digest"[^\n]*src\/q\.py[^\n]*sec\/sql-string-concat/);
  });

  // Seen 2026-11-30: diff and review against a ref that does not exist printed nothing and exited 0: clean.
  test("a base that is not a commit is a usage error, never clean", () => {
    const dir = changedRepo(UNSAFE);
    for (const cmd of ["diff", "review"]) {
      const r = main([cmd, "--base", "no-such-ref"], dir);
      assert.equal(r.code, 2, cmd);
      assert.match(r.text, /no-such-ref/, cmd);
    }
  });

  test("the JSON output holds the files and the review state", () => {
    const dir = changedRepo();
    const out = JSON.parse(spawnSync("node", [SCRIPT, "review", "--json"], { cwd: dir, encoding: "utf8" }).stdout);
    assert.deepEqual([out.files, out.review.stale], [["src/q.py"], []]);
  });

  describe("the JSON status", () => {
    const statusOf = (dir, ...args) => JSON.parse(spawnSync("node", [SCRIPT, "review", "--json", ...args], { cwd: dir, encoding: "utf8" }).stdout).status;
    const changed = (text) => {
      const dir = repo({ "src/q.py": SAFE, "src/r.py": SAFE, ...ARCH_OK });
      write(dir, { "src/q.py": text });
      return dir;
    };

    test("clean after a complete review with no finding", () => {
      assert.equal(statusOf(changed(SAFE + "# ok\n")), "clean");
    });

    test("stale when a changed file was not reviewed since its last edit", () => {
      assert.equal(statusOf(changed(SAFE + "# ok\n"), "--status"), "stale");
    });

    test("findings when the review found one", () => {
      assert.equal(statusOf(changed(UNSAFE)), "findings");
    });

    test("findings come before stale: an open finding and a file edited after the review", () => {
      const dir = changed(UNSAFE);
      main(["review"], dir);
      write(dir, { "src/r.py": SAFE + "# edit\n" });
      assert.equal(statusOf(dir, "--status"), "findings");
    });

    test("not-verified comes before stale: a crashed analyzer", () => {
      const dir = changed(SAFE + "# ok\n");
      process.env.FAKE_SAST_CRASH = "1";
      try {
        assert.equal(statusOf(dir), "not-verified");
      } finally {
        delete process.env.FAKE_SAST_CRASH;
      }
    });

    test("not-set-up when the project has no analyze row", () => {
      const dir = repo({ "src/q.py": SAFE }, { file: false });
      write(dir, { "src/q.py": SAFE + "# ok\n" });
      assert.equal(statusOf(dir), "not-set-up");
    });
  });
});
