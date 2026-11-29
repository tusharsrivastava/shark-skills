import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { check, findings, parseVerdict } from "./review-gate.mjs";

const review = ({
  verdict = "Request changes",
  intent = "The change caps the discount at 50 % for each invoice, so a bad import cannot zero an invoice.\n\nConfirmed: yes",
  facts = [
    "| Code health | same: 0 new | observed |",
    "| Test bite | bites: 2 of 2 | observed |",
    "| Regressions | none | observed |",
    "| Gate | gate:scoped passed | observed |",
  ],
  rows = [
    "| F1 | Blocker | correctness | `src/billing/invoice.py:27` | `round()` rounds half to even | An invoice of 0.425 bills 0.42; the contract says 0.43 | proved: `test_total_half_up` fails | open |",
  ],
  coverage = ["| `src/billing/invoice.py` | read | |", "| `tests/test_invoice.py` | read | |"],
} = {}) => `# Review: discount cap

| Item | Value |
| --- | --- |
| Verdict | ${verdict} |
| Scope | main...HEAD |

## Intent

${intent}

## Facts

| Check | Result | Label |
| --- | --- | --- |
${facts.join("\n")}

## Findings

| # | Label | Kind | File:line | Finding | Failure | Evidence | Status |
| --- | --- | --- | --- | --- | --- | --- | --- |
${rows.join("\n")}

## Coverage

| File | Status | Reason |
| --- | --- | --- |
${coverage.join("\n")}
`;

const nit = (n) => `| N${n} | Nit | style | \`src/a.py:${n}\` | name is short | | | open |`;

describe("parseVerdict", () => {
  test("reads the verdict and the case", () => {
    assert.deepEqual(parseVerdict("**Approve with comments (minor)**"), { verdict: "approve with comments", commentCase: "minor" });
    assert.deepEqual(parseVerdict("Request changes"), { verdict: "request changes", commentCase: null });
    assert.equal(parseVerdict("LGTM").verdict, null);
  });
});

describe("check", () => {
  test("a complete review with a proved Blocker passes", () => {
    assert.deepEqual(check(review()).problems, []);
  });

  test("a missing section and a missing Verdict row are problems", () => {
    const text = review().replace("| Verdict | Request changes |\n", "").replace(/## Coverage[\s\S]*$/, "");
    const { problems } = check(text);
    assert.ok(problems.some((p) => p.includes('"Verdict" row')));
    assert.ok(problems.some((p) => p.includes("## Coverage")));
  });

  test("an inferred Blocker must be a Question", () => {
    const rows = ["| F1 | Blocker | correctness | `a.py:3` | x | A refund of 10 pays out 20 to the customer | inferred from the code | open |"];
    assert.ok(check(review({ rows })).problems.some((p) => p.includes("inferred Blocker is a Question")));
  });

  test("a Blocker whose failure is a guess is a problem", () => {
    const rows = ["| F1 | Blocker | correctness | `a.py:3` | x | This might break refunds for some customers later | observed | open |"];
    assert.ok(check(review({ rows })).problems.some((p) => p.includes('guess ("might")')));
  });

  test("style cannot block: better, not perfect", () => {
    const rows = ["| F1 | Blocker | style | `a.py:3` | x | The name x does not say what the value holds | observed | open |"];
    assert.ok(check(review({ rows })).problems.some((p) => p.includes('kind "style" cannot block')));
  });

  test("Approve with an open Blocker is refused", () => {
    const { problems } = check(review({ verdict: "Approve" }));
    assert.ok(problems.some((p) => p.includes("open Blocker")));
  });

  test("a withdrawn Blocker does not stop Approve", () => {
    const rows = ["| F1 | Blocker | correctness | `a.py:3` | x | An invoice of 0.425 bills 0.42 for the customer | observed | withdrawn: the author showed the spec |"];
    assert.deepEqual(check(review({ verdict: "Approve", rows })).problems, []);
  });

  test("Approve is refused when the code health is worse or a new test is hollow", () => {
    const facts = ["| Code health | worse: 1 new error | observed |", "| Test bite | hollow: 1 of 2 | observed |", "| Regressions | none | observed |", "| Gate | passed | observed |"];
    const { problems } = check(review({ verdict: "Approve with comments (minor)", rows: [nit(1)], facts }));
    assert.ok(problems.some((p) => p.includes("code health is worse")));
    assert.ok(problems.some((p) => p.includes("hollow")));
  });

  test("Approve is refused when a new test fails at the head or the Regressions fact lists a failure", () => {
    const facts = (bite, regressions) => [
      "| Code health | same | observed |",
      `| Test bite | ${bite} | observed |`,
      `| Regressions | ${regressions} | observed |`,
      "| Gate | passed | observed |",
    ];
    const red = check(review({ verdict: "Approve", rows: [], facts: facts("fails at head: 1 of 1", "none") })).problems;
    assert.ok(red.some((p) => p.includes("fails at head")));
    const broken = check(review({ verdict: "Approve", rows: [], facts: facts("bites: 1 of 1", "tests/test_pay.py::test_refund passed at base, fails now") })).problems;
    assert.ok(broken.some((p) => p.includes("Regressions")));
    for (const ok of ["none", "not verified: no test key", "not configured"]) {
      assert.deepEqual(check(review({ verdict: "Approve", rows: [], facts: facts("bites: 1 of 1", ok) })).problems, []);
    }
    assert.ok(check(review({ verdict: "Request changes", facts: facts("fails at head: 1", "x fails now") })).problems.every((p) => !p.includes("Regressions")));
  });

  test("a Blocker failure with the words may or could in a stated fact is not a guess", () => {
    const failure = (text) => [`| F1 | Blocker | correctness | \`a.py:3\` | x | ${text} | observed | open |`];
    assert.deepEqual(check(review({ rows: failure("An invoice dated 31 May 2026 bills 0.42 instead of 0.43") })).problems, []);
    assert.deepEqual(check(review({ rows: failure("A viewer could delete invoice 7: the API returned HTTP 200") })).problems, []);
  });

  test("Approve with comments names its case, and plain Approve has no open Nit", () => {
    assert.ok(check(review({ verdict: "Approve with comments", rows: [nit(1)] })).problems.some((p) => p.includes("names its case")));
    assert.ok(check(review({ verdict: "Approve", rows: [nit(1)] })).problems.some((p) => p.includes('use "Approve with comments')));
    assert.deepEqual(check(review({ verdict: "Approve with comments (optional)", rows: [nit(1)] })).problems, []);
  });

  test("Rethink needs a design or intent Blocker; Request changes needs a Blocker", () => {
    assert.ok(check(review({ verdict: "Rethink" })).problems.some((p) => p.includes("design or intent")));
    assert.ok(check(review({ verdict: "Request changes", rows: [nit(1)] })).problems.some((p) => p.includes("no open Blocker")));
  });

  test("the Nit cap", () => {
    const rows = [1, 2, 3, 4, 5, 6].map(nit);
    assert.ok(check(review({ verdict: "Approve with comments (minor)", rows })).problems.some((p) => p.includes("6 Nits")));
    assert.deepEqual(check(review({ verdict: "Approve with comments (minor)", rows }), { nitCap: 6 }).problems, []);
  });

  test("deferred needs a queue item", () => {
    const later = (ref) => `| O1 | Optional | design | \`a.py:9\` | extract a class ${ref} | | | deferred |`;
    assert.ok(check(review({ verdict: "Approve with comments (optional)", rows: [later("")] })).problems.some((p) => p.includes("queue item")));
    assert.deepEqual(check(review({ verdict: "Approve with comments (optional)", rows: [later("(HANDOFF.md Q7)")] })).problems, []);
  });

  test("each changed file is in Coverage, and skimmed needs a reason", () => {
    const coverage = ["| `src/billing/invoice.py` | read | |", "| `poetry.lock` | skimmed | |"];
    const { problems } = check(review({ coverage }), { changed: ["src/billing/invoice.py", "tests/test_invoice.py", "poetry.lock"] });
    assert.ok(problems.some((p) => p.includes("tests/test_invoice.py is not listed")));
    assert.ok(problems.some((p) => p.includes('"skimmed" needs a reason')));
  });

  test("Intent needs the Confirmed line", () => {
    const { problems } = check(review({ intent: "The change caps the discount at 50 % for each invoice of the customer." }));
    assert.ok(problems.some((p) => p.includes("Confirmed:")));
  });

  test("a Facts row is missing", () => {
    const { problems } = check(review({ facts: ["| Code health | same | observed |"] }));
    assert.ok(problems.some((p) => p.includes('"test bite"')));
  });
});

describe("findings", () => {
  test("reads the labels without bold and colons", () => {
    const body = "| # | Label | Kind | File:line | Failure | Evidence | Status |\n| --- | --- | --- | --- | --- | --- | --- |\n| N1 | **Nit:** | style | `a.py:1` | | | open |";
    assert.equal(findings(body)[0].label, "nit");
  });
});

// Owner decision D-20261129-b034: a fact that nobody checked allows at most "Approve with comments (trusted)".
describe("approve with facts that were not verified", () => {
  const unverified = (codeHealth, testBite) => [
    `| Code health | ${codeHealth} | observed |`,
    `| Test bite | ${testBite} | observed |`,
    "| Regressions | none | observed |",
    "| Gate | passed | observed |",
  ];
  const ok = (verdict, facts) => check(review({ verdict, rows: [nit(1)], facts })).problems;

  test("Approve and Approve with comments (minor) are refused when Code health or Test bite is not verified", () => {
    assert.ok(check(review({ verdict: "Approve", rows: [], facts: unverified("not verified: no analyze row", "bites: 1 of 1") })).problems.some((p) => p.includes("(trusted)")));
    assert.ok(ok("Approve with comments (minor)", unverified("same: 0 new", "not verified: no JUnit report")).some((p) => p.includes("(trusted)")));
    assert.ok(ok("Approve with comments (optional)", unverified("not configured", "bites: 1 of 1")).some((p) => p.includes("(trusted)")));
  });

  test("Approve with comments (trusted) is allowed, and verified facts allow any approval", () => {
    assert.deepEqual(ok("Approve with comments (trusted)", unverified("not verified: no analyze row", "not verified: no JUnit report")), []);
    assert.deepEqual(ok("Approve with comments (minor)", unverified("same: 0 new", "no new tests")), []);
  });
});
