import test from "node:test";
import assert from "node:assert/strict";
import { normalizePhoneToE164, validatePhone } from "./phone.ts";

test("normalizes valid Indian mobile formats into E.164 +91", () => {
  assert.equal(normalizePhoneToE164("9876543210"), "+919876543210");
  assert.equal(normalizePhoneToE164("09876543210"), "+919876543210");
  assert.equal(normalizePhoneToE164("919876543210"), "+919876543210");
  assert.equal(normalizePhoneToE164("+91 98765 43210"), "+919876543210");
  assert.equal(normalizePhoneToE164("+91 (9876) 543-210"), "+919876543210");
});

test("normalizes valid international E.164 numbers", () => {
  assert.equal(normalizePhoneToE164("+1 415 555 2671"), "+14155552671");
  assert.equal(normalizePhoneToE164("+44 7911 123456"), "+447911123456");
  assert.equal(normalizePhoneToE164("+61-412-345-678"), "+61412345678");
  assert.equal(normalizePhoneToE164("+65 8123 4567"), "+6581234567");
});

test("rejects invalid Indian and international numbers", () => {
  const invalidCases = [
    "",
    "   ",
    null,
    undefined,
    "abc",
    "98765",
    "5999999999",
    "1234567890",
    "+911234567890",
    "+915000000000",
    "+9198765",
    "+91987654321",
    "+9198765432101",
    "+9109876543210",
    "+123",
    "+1234567890123456",
    "+0123456789",
    "++919876543210",
    "91+9876543210",
    "+91 98765 43210 ext 12",
  ];
  for (const input of invalidCases) {
    assert.equal(normalizePhoneToE164(input), null, `Expected invalid for ${String(input)}`);
    assert.equal(validatePhone(input).ok, false, `Expected error result for ${String(input)}`);
  }
});
