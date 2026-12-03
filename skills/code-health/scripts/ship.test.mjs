import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { bumpOf, nextVersion, shipState } from "./ship.mjs";

// T-20261202-5970, D-20261203-8d93: one reason (not ready) from a closed table of factors.
describe("the next version after the main tag", () => {
  test("fix a patch, feat a minor, a breaking change a major; on 0.x a breaking change is a minor", () => {
    assert.equal(bumpOf(["fix: a", "docs: b"]), "patch");
    assert.equal(bumpOf(["fix: a", "feat(pane): b"]), "minor");
    assert.equal(bumpOf(["feat!: a"]), "major");
    assert.equal(bumpOf(["refactor: a\n\nBREAKING CHANGE: the flag is gone"]), "major");
    assert.equal(bumpOf(["docs: a", "test: b"]), "patch", "any commit is at least a patch");
    assert.equal(bumpOf([]), null);
    assert.equal(nextVersion("v0.3.3", ["feat: a"]), "0.4.0");
    assert.equal(nextVersion("v0.3.3", ["fix: a"]), "0.3.4");
    assert.equal(nextVersion("v0.3.3", ["feat!: a"]), "0.4.0");
    assert.equal(nextVersion("v1.2.3", ["feat!: a"]), "2.0.0");
    assert.equal(nextVersion(null, ["feat: a"]), "0.1.0");
    assert.equal(nextVersion("v0.3.3", []), null);
  });
});

const CLEAR = { quality: { score: 99, grade: "A+" }, defects: 0, missing: 0, unjudged: 0, benchPassed: true, mainTagged: true };
const ship = (facts, ahead = 3) => shipState({ shipped: "0.3.3", next: "0.4.0", ahead, facts: { ...CLEAR, ...facts } });

describe("the ship state", () => {
  test("no commit after the tag is shipped; commits with no factor are shippable", () => {
    assert.deepEqual(ship({}, 0), { state: "shipped", shipped: "0.3.3", next: null, factors: [], firstFactor: null });
    assert.deepEqual(ship({}), { state: "shippable", shipped: "0.3.3", next: "0.4.0", factors: [], firstFactor: null });
  });

  test("each factor alone gives its short text and detail; an item that no one judged is a missing feature", () => {
    const cases = [
      [{ quality: { score: 79, grade: "C+" } }, { id: "quality", text: "low code quality", grade: "C+" }],
      [{ defects: 2 }, { id: "defects", text: "known defects", count: 2 }],
      [{ missing: 1 }, { id: "missing", text: "missing features", count: 1, unjudged: 0 }],
      [{ unjudged: 4 }, { id: "missing", text: "missing features", count: 4, unjudged: 4 }],
      [{ benchPassed: false }, { id: "bench", text: "not bench tested" }],
      [{ mainTagged: false }, { id: "tag", text: "main not tagged" }],
    ];
    for (const [facts, factor] of cases) assert.deepEqual(ship(facts).firstFactor, factor, factor.id);
    const all = ship({ quality: { score: 70, grade: "C-" }, defects: 1, benchPassed: false });
    assert.equal(all.state, "not-ready");
    assert.deepEqual(all.factors.map((f) => f.id), ["quality", "defects", "bench"]);
  });

  test("B- is not low quality, C+ is (D-20261203-e8ba); no grade is not a factor", () => {
    assert.equal(ship({ quality: { score: 80, grade: "B-" } }).state, "shippable");
    assert.equal(ship({ quality: { score: 79, grade: "C+" } }).state, "not-ready");
    assert.equal(ship({ quality: null }).state, "shippable");
  });

  test("a ship:check exit code replaces the table", () => {
    assert.equal(ship({ defects: 3, check: { exit: 0 } }).state, "shippable");
    assert.deepEqual(ship({ check: { exit: 1 } }).firstFactor, { id: "check", text: "ship:check fails" });
  });
});
