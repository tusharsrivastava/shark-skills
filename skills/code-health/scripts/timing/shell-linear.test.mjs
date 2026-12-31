// The linear-time tests of the shell reader. They measure time, so the gate runs this file alone, in its own step, with
// no other test file in parallel (D-20261210-d375): a busy parallel suite pushed a linear shape over the limit.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import fc from "fast-check";
import { stepsOf, withoutHeredocs } from "../shell.mjs";
import { keywordSteps, pieces } from "../testdata/shell-pieces.mjs";

const CWD = "/A/work";
const read = (command) => stepsOf(command, CWD);

describe("cost", () => {
  test("a long command is read in linear time", () => {
    for (const c of ["(".repeat(5000), "$(".repeat(2000), "((".repeat(3000), "cat <<E\n".repeat(3000), "`".repeat(9999), "if ".repeat(9999), "for x in a; do cd b; ".repeat(2000), "a ".repeat(50000)]) {
      const ms = fastest(() => {
        read(c);
        withoutHeredocs(c);
      }, 3);
      assert.ok(ms < 1000, `${c.slice(0, 20)}: ${ms.toFixed(0)} ms (fastest of 3 runs)`);
    }
  });
});

const LONG = 100_000;
const SHORT = 20_000;
const shapesOf = (n) => ({
  paren: "(".repeat(n),
  substitutions: "x" + "$(a)".repeat(n / 4),
  arithmetic: "((a;".repeat(n / 4),
  steps: "a;".repeat(n / 2),
  make: "make test-a;".repeat(n / 12),
  words: "node --test " + "a ".repeat(n / 2),
  cases: "while a;do case b in x) c;; esac;".repeat(n / 34),
  cds: "cd nope;git add a;".repeat(n / 18),
  commits: "git commit -m x;".repeat(n / 16),
  heredocs: "cat <<A;".repeat(n / 8) + "\n" + "x\n".repeat(n / 2),
  heads: "cat <<A\nA\n".repeat(n / 10),
  braces: "${a}".repeat(n / 4),
  quoted: '"$(a)"'.repeat(n / 6),
  groups: "{ a; ".repeat(n / 5),
  // T-20261202-c4a8: a long run of "!" or of "{" with no command after it.
  bangs: "! ".repeat(n / 2),
  opens: "{ ".repeat(n / 2),
  loops: "for x in a; do cd b; ".repeat(n / 20),
  missing: "cd /nope && git add a;".repeat(n / 22),
  made: "mkdir " + "a ".repeat(n / 4) + ";" + "cd /nope;".repeat(n / 18),
  makers: "mkdir d;git worktree add -b x w;git clone u r;git init n;cd /nope;".repeat(n / 65),
  deep: "mkdir -p " + "a/".repeat(n / 4) + ";cd /nope;" + "git -C " + "a/".repeat(n / 4) + " init n;cd n;",
  // T-20261215-8081: a maker in an earlier stage of a pipe, read for each cd of a later stage.
  pipeMakers: "mkdir a | cd a;".repeat(n / 15),
  nestedPipes: "mkdir a | { cd a; ".repeat(n / 18),
});
const LONG_SHAPES = shapesOf(LONG);
const SHORT_SHAPES = shapesOf(SHORT);

/** The fastest of `runs` runs in ms, after one warm-up run: load only adds time, so the minimum is the least noise. */
function fastest(run, runs = 5) {
  run();
  let best = Infinity;
  for (let i = 0; i < runs; i++) {
    const start = performance.now();
    run();
    best = Math.min(best, performance.now() - start);
  }
  return best;
}

// A ratio, not a fixed time: a fixed 1 s limit failed under load (the timed tests in the task store). 5 times the
// characters takes about 5 times as long when the reader is linear, and about 25 times when it is quadratic.
const MAX_RATIO = 12;
const FLOOR_MS = 2;
// Noise made one ratio too high (14.4 for a linear shape on a CI runner, 2026-12-03); the fuzz test below tries again.
const TRIES = 3;

describe("the reader takes linear time", () => {
  for (const name of Object.keys(LONG_SHAPES)) {
    const grows = (run) => {
      const ratio = fastest(() => run(LONG_SHAPES[name])) / Math.max(fastest(() => run(SHORT_SHAPES[name])), FLOOR_MS);
      assert.ok(ratio < MAX_RATIO, `${name}: ${LONG} characters took ${ratio.toFixed(1)} times as long as ${SHORT} (fastest of 5 runs each)`);
    };
    test(`${name}: ${LONG} characters take at most ${MAX_RATIO} times as long as ${SHORT}`, () =>
      grows((command) => {
        read(command);
        withoutHeredocs(command);
      }));
    test(`${name}: ${LONG} characters take at most ${MAX_RATIO} times as long as ${SHORT}, with folders that are not there`, () =>
      grows((command) => stepsOf(command, CWD, () => false)));
  }
});

describe("fuzz: generated text grows in linear time (fast-check)", () => {
  // The ratio of the growth test above: a linear reader takes about 5 times as long for 5 times the text.
  const FUZZ_LONG = LONG;
  const FUZZ_SHORT = SHORT;
  const repeated = (unit, n) => unit.repeat(Math.ceil(n / unit.length)).slice(0, n);
  const ratioOf = (unit) => {
    const run = (command) => () => stepsOf(command, CWD, () => false);
    const once = () => fastest(run(repeated(unit, FUZZ_LONG))) / Math.max(fastest(run(repeated(unit, FUZZ_SHORT))), FLOOR_MS);
    let ratio = once();
    for (let tries = 1; tries < TRIES && ratio >= MAX_RATIO; tries++) ratio = Math.min(ratio, once());
    return ratio;
  };
  test(`a generated text repeated to ${FUZZ_LONG} characters takes at most ${MAX_RATIO} times as long as to ${FUZZ_SHORT}`, () => {
    fc.assert(
      fc.property(fc.oneof(pieces(4), keywordSteps), (unit) => {
        const ratio = ratioOf(`${unit} `);
        assert.ok(ratio < MAX_RATIO, `${JSON.stringify(unit)}: ${ratio.toFixed(1)} times`);
      }),
      { numRuns: 40 },
    );
  });

});
