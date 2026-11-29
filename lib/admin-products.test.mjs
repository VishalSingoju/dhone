import test from "node:test";
import assert from "node:assert/strict";
import {
  isValidNonNegInt,
  isValidPricePaise,
  parseNonNegInt,
  parsePositiveRupeesToPaise,
  PG_INT4_MAX,
} from "./admin-products.ts";

test("parsePositiveRupeesToPaise parses valid positive rupee amounts into integer paise", () => {
  assert.equal(parsePositiveRupeesToPaise("249.50"), 24950);
  assert.equal(parsePositiveRupeesToPaise(" 100 "), 10000);
  assert.equal(parsePositiveRupeesToPaise(42), 4200);
  assert.equal(parsePositiveRupeesToPaise(0.01), 1);
});

test("parsePositiveRupeesToPaise rejects zero, negative, empty, and non-finite inputs", () => {
  for (const bad of [0, "0", -10, "-5.5", "", "   ", "abc", NaN, Infinity, null, undefined]) {
    assert.equal(parsePositiveRupeesToPaise(bad), null, `expected null for ${String(bad)}`);
  }
});

test("parseNonNegInt parses valid non-negative integers and rejects invalid values", () => {
  assert.equal(parseNonNegInt(0), 0);
  assert.equal(parseNonNegInt("0"), 0);
  assert.equal(parseNonNegInt(" 25 "), 25);
  for (const bad of [-1, "-5", 1.5, "2.5", "", "   ", "abc", NaN, Infinity, null, undefined]) {
    assert.equal(parseNonNegInt(bad), null, `expected null for ${String(bad)}`);
  }
});

test("isValidPricePaise and isValidNonNegInt enforce integer DB boundaries", () => {
  assert.equal(isValidPricePaise(100), true);
  assert.equal(isValidPricePaise(0), false);
  assert.equal(isValidPricePaise(-50), false);
  assert.equal(isValidPricePaise(12.5), false);
  assert.equal(isValidPricePaise(null), false);
  assert.equal(isValidPricePaise("100"), false);

  assert.equal(isValidNonNegInt(0), true);
  assert.equal(isValidNonNegInt(15), true);
  assert.equal(isValidNonNegInt(-1), false);
  assert.equal(isValidNonNegInt(1.5), false);
  assert.equal(isValidNonNegInt(NaN), false);
  assert.equal(isValidNonNegInt("0"), false);
});

test("PG_INT4_MAX upper bound accepts 2147483647 and rejects overflows", () => {
  assert.equal(PG_INT4_MAX, 2147483647);

  assert.equal(isValidPricePaise(PG_INT4_MAX), true);
  assert.equal(isValidNonNegInt(PG_INT4_MAX), true);
  assert.equal(parseNonNegInt(PG_INT4_MAX), PG_INT4_MAX);
  assert.equal(parsePositiveRupeesToPaise(21474836.47), PG_INT4_MAX);
  assert.equal(parsePositiveRupeesToPaise("21474836.47"), PG_INT4_MAX);

  for (const overflow of [2147483648, 2500000000, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(isValidPricePaise(overflow), false);
    assert.equal(isValidNonNegInt(overflow), false);
    assert.equal(parseNonNegInt(overflow), null);
    assert.equal(parseNonNegInt(String(overflow)), null);
  }
  assert.equal(parsePositiveRupeesToPaise(21474836.48), null);
  assert.equal(parsePositiveRupeesToPaise("25000000"), null);
  assert.equal(parsePositiveRupeesToPaise(Number.MAX_SAFE_INTEGER + 1), null);
});
