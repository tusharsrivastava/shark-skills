import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { applyDiscount, formatMoney, splitEvenly, toCents } from "../src/money.js";

describe("toCents", () => {
  test("whole and fractional amounts", () => {
    assert.equal(toCents("12.30"), 1230);
    assert.equal(toCents("7"), 700);
    assert.equal(toCents("-0.5"), -50);
  });
});

describe("formatMoney", () => {
  test("two decimals and the sign", () => {
    assert.equal(formatMoney(1230), "€12.30");
    assert.equal(formatMoney(-5), "-€0.05");
  });
});

describe("splitEvenly", () => {
  // The shares must add up to the total: no cent is lost or made up (Invariant 1).
  test("an even total", () => {
    assert.deepEqual(splitEvenly(900, 3), [300, 300, 300]);
  });
  test("an uneven total keeps every cent", () => {
    const shares = splitEvenly(1000, 3);
    assert.equal(shares.reduce((a, b) => a + b, 0), 1000);
  });
  test("the extra cents go to the first shares", () => {
    assert.deepEqual(splitEvenly(101, 4), [26, 25, 25, 25]);
  });
});

describe("applyDiscount", () => {
  test("rounds half up to a cent", () => {
    assert.equal(applyDiscount(999, 10), 899);
    assert.equal(applyDiscount(1000, 15), 850);
  });
});
