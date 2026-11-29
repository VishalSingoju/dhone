import assert from "node:assert/strict";
import { safeFetch } from "./env.mjs";

export function validOrderPayload({
  customerName = "E2E Shopper",
  customerEmail,
  customerPhone = "+919876543210",
  variantId,
  qty = 1,
  items,
  saveAddress = false,
  turnstileToken,
} = {}) {
  return {
    customerName,
    customerEmail,
    customerPhone,
    address: {
      line1: "42 Organic Lane",
      line2: "Near Mustard Mill",
      city: "Jaipur",
      state: "Rajasthan",
      postalCode: "302001",
    },
    items: items ?? [{ variantId, qty }],
    saveAddress,
    ...(turnstileToken !== undefined ? { turnstileToken } : {}),
  };
}

let testIpCounter = 1;
function nextSyntheticIp() {
  const n = testIpCounter++;
  const a = 1 + ((n >> 8) % 250);
  const b = 1 + (n % 250);
  return `203.0.${a}.${b}`;
}

export async function apiRequest(baseUrl, method, pathname, { body, rawBody, cookie, headers = {} } = {}) {
  const reqHeaders = { ...headers };
  if (cookie) reqHeaders.Cookie = cookie;
  if (
    method.toUpperCase() === "POST" &&
    pathname === "/api/orders" &&
    !reqHeaders["x-forwarded-for"] &&
    !reqHeaders["X-Forwarded-For"]
  ) {
    reqHeaders["x-forwarded-for"] = nextSyntheticIp();
  }
  const upperMethod = method.toUpperCase();
  let payload;
  if (upperMethod !== "GET" && upperMethod !== "HEAD") {
    if (rawBody !== undefined) {
      payload = rawBody;
      if (!reqHeaders["Content-Type"]) reqHeaders["Content-Type"] = "application/json";
    } else if (body !== undefined) {
      payload = JSON.stringify(body);
      if (!reqHeaders["Content-Type"]) reqHeaders["Content-Type"] = "application/json";
    }
  }
  return safeFetch(`${baseUrl}${pathname}`, {
    method,
    headers: reqHeaders,
    body: payload,
    redirect: "manual",
  });
}

export function parseRupeesToPaise(str) {
  const m = String(str).replace(/,/g, "").match(/₹\s*(\d+(?:\.\d{1,2})?)/);
  if (!m) return null;
  return Math.round(Number(m[1]) * 100);
}

/**
 * Finds and fills an input in the current page by label text, placeholder, name, or type.
 * Uses React-compatible native property setter via cdp.evaluate.
 */
export async function fillFieldByHint(cdp, hints, value, { required = true, timeoutMs = 3000 } = {}) {
  const hintsJson = JSON.stringify(hints.map((h) => h.toLowerCase()));
  const found = await cdp
    .waitFor(
      `(() => {
        const hints = ${hintsJson};
        const inputs = Array.from(document.querySelectorAll('input, textarea'));
        for (const inp of inputs) {
          const ph = (inp.getAttribute('placeholder') || '').toLowerCase();
          const nm = (inp.getAttribute('name') || '').toLowerCase();
          const id = (inp.getAttribute('id') || '').toLowerCase();
          const ar = (inp.getAttribute('aria-label') || '').toLowerCase();
          const tp = (inp.getAttribute('type') || '').toLowerCase();
          const lbl = inp.closest('div, label')?.querySelector('label')?.innerText?.toLowerCase() || '';
          const hay = [ph, nm, id, ar, tp, lbl].join(' ');
          if (hints.some(h => hay.includes(h))) return true;
        }
        return false;
      })()`,
      { timeoutMs, message: `Field not found for hints ${hints.join("/")}` }
    )
    .catch(() => false);

  if (!found) {
    if (required) {
      assert.fail(`Expected input field matching [${hints.join(", ")}] on ${await cdp.evaluate("window.location.pathname")}`);
    }
    return false;
  }

  await cdp.evaluate(`(() => {
    const hints = ${hintsJson};
    const inputs = Array.from(document.querySelectorAll('input, textarea'));
    const target = inputs.find(inp => {
      const ph = (inp.getAttribute('placeholder') || '').toLowerCase();
      const nm = (inp.getAttribute('name') || '').toLowerCase();
      const id = (inp.getAttribute('id') || '').toLowerCase();
      const ar = (inp.getAttribute('aria-label') || '').toLowerCase();
      const tp = (inp.getAttribute('type') || '').toLowerCase();
      const lbl = inp.closest('div, label')?.querySelector('label')?.innerText?.toLowerCase() || '';
      const hay = [ph, nm, id, ar, tp, lbl].join(' ');
      return hints.some(h => hay.includes(h));
    });
    if (!target) throw new Error('Input disappeared');
    target.focus();
    const proto = target.tagName === 'TEXTAREA'
      ? window.HTMLTextAreaElement.prototype
      : window.HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (setter) setter.call(target, ${JSON.stringify(String(value))});
    else target.value = ${JSON.stringify(String(value))};
    target.dispatchEvent(new Event('input', { bubbles: true }));
    target.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  return true;
}

export async function uiLogin(cdp, baseUrl, email, password, { nextPath } = {}) {
  const qs = nextPath ? `?next=${encodeURIComponent(nextPath)}` : "";
  await cdp.goto(`${baseUrl}/login${qs}`);
  await cdp.fill('input[type="email"]', email);
  await cdp.fill('input[type="password"]', password);
  await cdp.click('button[type="submit"]');
}

export async function uiRegister(
  cdp,
  baseUrl,
  { fullName, email, phone, password, confirmPassword }
) {
  await cdp.goto(`${baseUrl}/register`);
  await fillFieldByHint(cdp, ["full name", "name"], fullName);
  await cdp.fill('input[type="email"]', email);
  await fillFieldByHint(cdp, ["phone", "mobile", "tel"], phone, {
    required: true,
    timeoutMs: 2500,
  });
  // Fill password (first password input) and confirm password if present
  const pwCount = await cdp.evaluate(`document.querySelectorAll('input[type="password"]').length`);
  assert.ok(pwCount >= 1, "Expected password input on /register");
  await cdp.evaluate(`(() => {
    const pws = Array.from(document.querySelectorAll('input[type="password"]'));
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    if (pws[0]) {
      pws[0].focus();
      setter.call(pws[0], ${JSON.stringify(password)});
      pws[0].dispatchEvent(new Event('input', { bubbles: true }));
      pws[0].dispatchEvent(new Event('change', { bubbles: true }));
    }
    if (pws[1]) {
      pws[1].focus();
      setter.call(pws[1], ${JSON.stringify(confirmPassword ?? password)});
      pws[1].dispatchEvent(new Event('input', { bubbles: true }));
      pws[1].dispatchEvent(new Event('change', { bubbles: true }));
    }
  })()`);
  await cdp.click('button[type="submit"]');
}

export async function uiAdminLogin(cdp, baseUrl, email, password) {
  await cdp.goto(`${baseUrl}/admin/login`);
  await cdp.fill('input[type="email"]', email);
  await cdp.fill('input[type="password"]', password);
  await cdp.click('button[type="submit"]');
}

export async function uiAddProductToCart(cdp, baseUrl, slug, qty = 1) {
  await cdp.goto(`${baseUrl}/product/${slug}`);
  await cdp.waitFor(
    `Array.from(document.querySelectorAll('button')).some(b => b.innerText.includes('Add to cart'))`,
    { timeoutMs: 4000, message: `Add to cart button not found on /product/${slug}` }
  );
  for (let i = 1; i < qty; i++) {
    await cdp.click('button[aria-label="Increase quantity"]');
  }
  await cdp.clickButtonText("Add to cart");
  await cdp.waitFor(
    `Boolean(localStorage.getItem('dhone-cart-v2') && localStorage.getItem('dhone-cart-v2') !== '[]')`,
    { timeoutMs: 4000, message: "Cart item did not persist to localStorage after Add to cart" }
  );
}

export async function uiSignOutFromAccount(cdp, baseUrl) {
  await cdp.goto(`${baseUrl}/account`);
  await cdp.waitFor(
    `Array.from(document.querySelectorAll('button')).some(b => b.innerText.includes('Sign out'))`,
    { timeoutMs: 4000, message: "Sign out button not found on /account" }
  );
  await cdp.clickButtonText("Sign out");
  await cdp.waitFor(
    `!window.location.pathname.startsWith('/account')`,
    { timeoutMs: 4000, message: "Did not navigate away from /account after Sign out" }
  );
}

export async function uiFillCartDeliveryForm(
  cdp,
  {
    name = "E2E Shopper",
    email = "e2e@example.com",
    phone = "+919876543210",
    line1 = "42 Organic Lane",
    line2 = "Near Mustard Mill",
    city = "Jaipur",
    state = "Rajasthan",
    postalCode = "302001",
  } = {}
) {
  await cdp.fill('input[placeholder="Full name"]', name);
  await cdp.fill('input[placeholder="Email"]', email);
  await cdp.fill('input[placeholder="Phone"]', phone);
  await cdp.fill('input[placeholder="Address line 1"]', line1);
  await cdp.fill('input[placeholder*="Apartment"]', line2);
  await cdp.fill('input[placeholder="City"]', city);
  await cdp.fill('input[placeholder="State"]', state);
  await cdp.fill('input[placeholder="PIN code"]', postalCode);
}
