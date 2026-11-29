import test from "node:test";
import assert from "node:assert/strict";
import {
  calcDeliveryPaise,
  DELIVERY_FEE_PAISE,
  formatPaise,
  FREE_DELIVERY_PAISE,
  mergeCartLines,
  parseCart,
} from "./cart.ts";
import { products } from "./products.ts";

test("parseCart handles empty, malformed, and invalid JSON safely", () => {
  assert.deepEqual(parseCart(null), []);
  assert.deepEqual(parseCart(""), []);
  assert.deepEqual(parseCart("{not json"), []);
  assert.deepEqual(parseCart("null"), []);
  assert.deepEqual(parseCart("{}"), []);
});

test("parseCart filters invalid entries, floors qty, and merges duplicate variants", () => {
  const raw = JSON.stringify([
    { variantId: "v-1", qty: 2 },
    { variantId: "v-1", qty: 1.9 },
    { variantId: "v-2", qty: 0 },
    { variantId: "v-2", qty: -3 },
    { variantId: "", qty: 5 },
    { variantId: 123, qty: 2 },
    null,
  ]);
  assert.deepEqual(parseCart(raw), [{ variantId: "v-1", qty: 3 }]);
});

test("mergeCartLines sums overlapping variant quantities", () => {
  const merged = mergeCartLines(
    [{ variantId: "v-1", qty: 2 }],
    [
      { variantId: "v-1", qty: 1 },
      { variantId: "v-2", qty: 3 },
    ]
  );
  assert.deepEqual(merged, [
    { variantId: "v-1", qty: 3 },
    { variantId: "v-2", qty: 3 },
  ]);
});

test("calcDeliveryPaise and formatPaise enforce realistic INR threshold and formatting", () => {
  assert.equal(FREE_DELIVERY_PAISE, 49900);
  assert.equal(DELIVERY_FEE_PAISE, 4900);
  assert.equal(calcDeliveryPaise(0), 0);
  assert.equal(calcDeliveryPaise(49899), 4900);
  assert.equal(calcDeliveryPaise(49900), 0);
  assert.equal(calcDeliveryPaise(FREE_DELIVERY_PAISE - 1), DELIVERY_FEE_PAISE);
  assert.equal(calcDeliveryPaise(FREE_DELIVERY_PAISE), 0);
  assert.equal(formatPaise(10000), "₹100.00");
});

test("fallback catalog products have realistic INR prices", () => {
  assert.ok(products.length > 0);
  for (const p of products) {
    assert.ok(p.price >= 20, `${p.slug} price should be realistic INR >= 20`);
    assert.ok(Number.isInteger(p.price * 100), `${p.slug} price must map to integer paise`);
  }
});
