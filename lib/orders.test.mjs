import test from "node:test";
import assert from "node:assert/strict";
import {
  createOrderRateLimiter,
  extractClientIp,
  MAX_ORDER_LINE_QTY,
  validateOrderInput,
  verifyTurnstileToken,
} from "./orders.ts";

function validPayload(overrides = {}) {
  return {
    customerName: "Asha Rao",
    customerEmail: "asha@example.com",
    customerPhone: "+919876543210",
    address: {
      line1: "12 MG Road",
      line2: "Near Park",
      city: "Bengaluru",
      state: "Karnataka",
      postalCode: "560001",
    },
    items: [{ variantId: "var-1", qty: 2 }],
    ...overrides,
  };
}

test("extractClientIp prefers first x-forwarded-for, then x-real-ip, else unknown", () => {
  assert.equal(
    extractClientIp(new Headers({ "x-forwarded-for": "203.0.113.5, 10.0.0.1" })),
    "203.0.113.5"
  );
  assert.equal(extractClientIp(new Headers({ "x-real-ip": "198.51.100.2" })), "198.51.100.2");
  assert.equal(extractClientIp(new Headers()), "unknown");
});

test("validateOrderInput accepts valid input and merges duplicate variant quantities up to cap", () => {
  const res = validateOrderInput(
    validPayload({
      items: [
        { variantId: "var-1", qty: 10 },
        { variantId: "var-1", qty: 10 },
      ],
    })
  );
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.deepEqual(res.value.items, [{ variant_id: "var-1", qty: MAX_ORDER_LINE_QTY }]);
  }
});

test("validateOrderInput rejects invalid fields, empty carts, and out-of-range quantities", () => {
  assert.equal(validateOrderInput(null).ok, false);
  assert.equal(validateOrderInput(validPayload({ customerEmail: "bad-email" })).ok, false);
  assert.equal(validateOrderInput(validPayload({ customerEmail: "a@b..com" })).ok, false);
  assert.equal(validateOrderInput(validPayload({ customerEmail: "a@b.com." })).ok, false);
  assert.equal(validateOrderInput(validPayload({ customerEmail: ".a@b.com" })).ok, false);
  assert.equal(validateOrderInput(validPayload({ customerEmail: "first.last@sub.example.com" })).ok, true);
  assert.equal(validateOrderInput(validPayload({ customerPhone: "   " })).ok, false);
  assert.equal(validateOrderInput(validPayload({ items: [] })).ok, false);
  assert.equal(validateOrderInput(validPayload({ items: [{ variantId: "v", qty: 0 }] })).ok, false);
  assert.equal(validateOrderInput(validPayload({ items: [{ variantId: "v", qty: -2 }] })).ok, false);
  assert.equal(validateOrderInput(validPayload({ items: [{ variantId: "v", qty: 1.5 }] })).ok, false);
  assert.equal(validateOrderInput(validPayload({ items: [{ variantId: "v", qty: 21 }] })).ok, false);
  assert.equal(
    validateOrderInput(
      validPayload({
        items: [
          { variantId: "v", qty: 12 },
          { variantId: "v", qty: 9 },
        ],
      })
    ).ok,
    false
  );
});

test("createOrderRateLimiter enforces per-email and per-IP caps and resets after window", () => {
  let now = 1_000_000;
  const limiter = createOrderRateLimiter({
    emailMax: 2,
    ipMax: 3,
    windowMs: 60_000,
    nowFn: () => now,
  });

  // Same email across rotating IPs hits emailMax = 2
  assert.equal(limiter.check("1.1.1.1", "User@Example.com").allowed, true);
  assert.equal(limiter.check("2.2.2.2", "user@example.com").allowed, true);
  const emailBlocked = limiter.check("3.3.3.3", "user@example.com");
  assert.equal(emailBlocked.allowed, false);
  assert.ok(emailBlocked.retryAfterSeconds >= 1);

  // Same IP across rotating emails hits ipMax = 3
  assert.equal(limiter.check("9.9.9.9", "a@example.com").allowed, true);
  assert.equal(limiter.check("9.9.9.9", "b@example.com").allowed, true);
  assert.equal(limiter.check("9.9.9.9", "c@example.com").allowed, true);
  const ipBlocked = limiter.check("9.9.9.9", "d@example.com");
  assert.equal(ipBlocked.allowed, false);

  // After window expires, both are allowed again
  now += 61_000;
  assert.equal(limiter.check("9.9.9.9", "user@example.com").allowed, true);
});

test("verifyTurnstileToken skips when secretKey unset and enforces token when configured", async () => {
  assert.deepEqual(
    await verifyTurnstileToken({ token: "", secretKey: undefined }),
    { ok: true }
  );
  assert.deepEqual(
    await verifyTurnstileToken({ token: "", secretKey: "   " }),
    { ok: true }
  );

  const missing = await verifyTurnstileToken({ token: "   ", secretKey: "secret" });
  assert.equal(missing.ok, false);
  if (!missing.ok) assert.equal(missing.status, 400);

  const rejected = await verifyTurnstileToken({
    token: "bad-tok",
    secretKey: "secret",
    fetchFn: async () =>
      new Response(JSON.stringify({ success: false }), { status: 200 }),
  });
  assert.equal(rejected.ok, false);
  if (!rejected.ok) assert.equal(rejected.status, 403);

  const stringFalse = await verifyTurnstileToken({
    token: "bad-tok",
    secretKey: "secret",
    fetchFn: async () =>
      new Response(JSON.stringify({ success: "false" }), { status: 200 }),
  });
  assert.equal(stringFalse.ok, false);
  if (!stringFalse.ok) assert.equal(stringFalse.status, 403);

  const accepted = await verifyTurnstileToken({
    token: "good-tok",
    secretKey: "secret",
    remoteIp: "203.0.113.5",
    fetchFn: async () =>
      new Response(JSON.stringify({ success: true }), { status: 200 }),
  });
  assert.deepEqual(accepted, { ok: true });
});
