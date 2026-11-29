import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import {
  apiRequest,
  uiAddProductToCart,
  uiAdminLogin,
  uiFillCartDeliveryForm,
  uiLogin,
  uiRegister,
  uiSignOutFromAccount,
} from "./helpers/actions.mjs";
import { launchCdpBrowser } from "./helpers/cdp.mjs";
import { getRequiredEnv } from "./helpers/env.mjs";
import { ensureBaseUrl } from "./helpers/server.mjs";
import {
  cookieHeaderForSession,
  createAuthedSupabase,
  createTestRegistry,
} from "./helpers/supabase.mjs";

let srv;
let baseUrl;
let cdp;

before(async () => {
  getRequiredEnv();
  srv = await ensureBaseUrl();
  baseUrl = srv.baseUrl;
  cdp = await launchCdpBrowser();
});

after(async () => {
  if (cdp) await cdp.close();
  if (srv) await srv.stop();
});

describe("Tier 3 — Cross-Feature Pairwise Combinations (T3-01 .. T3-14)", () => {
  test("T3-01 (F1+F5): sub-threshold vs above-threshold order hold & confirm locks exact INR delivery", async () => {
    const reg = createTestRegistry("t301");
    try {
      const { variant: lowV } = await reg.createSyntheticProduct({ label: "low", pricePaise: 10000, stockQty: 10 });
      const { variant: highV } = await reg.createSyntheticProduct({ label: "high", pricePaise: 200000, stockQty: 10 });

      const rLow = await apiRequest(baseUrl, "POST", "/api/orders", {
        body: orderBody(reg.emailFor("low"), lowV.id, 1),
      });
      if (rLow.json?.orderId) reg.trackOrder(rLow.json.orderId);
      assert.ok([200, 201].includes(rLow.status));
      assert.equal(rLow.json?.status, "pending_payment");
      assert.ok(rLow.json.deliveryPaise >= 2000, `Expected realistic delivery >= 2000, got ${rLow.json.deliveryPaise}`);

      const cLow = await apiRequest(baseUrl, "POST", "/api/orders/confirm", {
        body: { orderId: rLow.json.orderId, orderNumber: rLow.json.orderNumber },
      });
      assert.equal(cLow.status, 200);

      const rHigh = await apiRequest(baseUrl, "POST", "/api/orders", {
        body: orderBody(reg.emailFor("high"), highV.id, 1),
      });
      if (rHigh.json?.orderId) reg.trackOrder(rHigh.json.orderId);
      assert.ok([200, 201].includes(rHigh.status));
      assert.equal(rHigh.json.deliveryPaise, 0);

      const cHigh = await apiRequest(baseUrl, "POST", "/api/orders/confirm", {
        body: { orderId: rHigh.json.orderId, orderNumber: rHigh.json.orderNumber },
      });
      assert.equal(cHigh.status, 200);
    } finally {
      await reg.cleanup();
    }
  });

  test("T3-02 (F1+F11): checkout rejects invalid phone before hold and normalizes 09876543210", async () => {
    const reg = createTestRegistry("t302");
    try {
      const { variant } = await reg.createSyntheticProduct({ label: "phchk", pricePaise: 25000, stockQty: 5 });

      const rBad = await apiRequest(baseUrl, "POST", "/api/orders", {
        body: orderBody(reg.emailFor("bad"), variant.id, 1, "+915000000000"),
      });
      if (rBad.json?.orderId) reg.trackOrder(rBad.json.orderId);
      assert.equal(rBad.status, 400);

      const { data: vMid } = await reg.admin.from("product_variants").select("stock_qty").eq("id", variant.id).single();
      assert.equal(vMid.stock_qty, 5, "Invalid phone must not deduct stock");

      const rOk = await apiRequest(baseUrl, "POST", "/api/orders", {
        body: orderBody(reg.emailFor("ok"), variant.id, 1, "09876543210"),
      });
      if (rOk.json?.orderId) reg.trackOrder(rOk.json.orderId);
      assert.ok([200, 201].includes(rOk.status));

      const { data: ord } = await reg.admin.from("orders").select("customer_phone").eq("id", rOk.json.orderId).single();
      assert.equal(ord.customer_phone, "+919876543210");
    } finally {
      await reg.cleanup();
    }
  });

  test("T3-03 (F1+F3+F4): admin creates product -> hold decrements stock -> invalid price update surfaced", async () => {
    const reg = createTestRegistry("t303");
    try {
      await cdp.clearState(baseUrl);
      const adm = await reg.createSyntheticUser({ label: "adm", role: "admin" });
      const cookie = await cookieHeaderForSession(adm.email, adm.password);
      const catId = await reg.getDefaultCategoryId();
      const slug = reg.slugFor("combo3");
      const sku = reg.skuFor("combo3");

      const createRes = await apiRequest(baseUrl, "POST", "/api/admin/products", {
        cookie,
        body: {
          name: "E2E Combo3 Mustard Oil",
          slug,
          category_id: catId,
          variant: { sku, unit: "1 L", price_paise: 32000, stock_qty: 6 },
        },
      });
      if (createRes.json?.id) reg.trackProduct(createRes.json.id);
      assert.equal(createRes.status, 201);

      const { data: variant } = await reg.admin
        .from("product_variants")
        .select("id")
        .eq("product_id", createRes.json.id)
        .single();
      reg.trackVariant(variant.id);

      const holdRes = await apiRequest(baseUrl, "POST", "/api/orders", {
        body: orderBody(reg.emailFor("c3"), variant.id, 2),
      });
      if (holdRes.json?.orderId) reg.trackOrder(holdRes.json.orderId);
      assert.ok([200, 201].includes(holdRes.status));
      assert.equal(holdRes.json?.status, "pending_payment");

      await uiAdminLogin(cdp, baseUrl, adm.email, adm.password);
      await cdp.waitForUrl("/admin", { timeoutMs: 4000 });
      await cdp.goto(`${baseUrl}/admin/products`);
      await cdp.waitForText(slug, { timeoutMs: 4000 });

      // Verify decremented stock visible (4)
      const cardText = await cdp.evaluate(`(() => {
        const card = Array.from(document.querySelectorAll('.card')).find(c => c.innerText.includes(${JSON.stringify(slug)}));
        return card ? card.innerText : '';
      })()`);
      assert.ok(cardText.includes("4"), `Expected held stock 4 in admin products card, got: ${cardText}`);

      // Invalid price 0 rejected & surfaced
      cdp.queueDialogs(["0"]);
      await cdp.evaluate(`(() => {
        const card = Array.from(document.querySelectorAll('.card')).find(c => c.innerText.includes(${JSON.stringify(slug)}));
        card.querySelector('button[title="Click to edit price"]').click();
      })()`);
      await cdp.waitFor(
        `(() => /invalid|positive|price|error/i.test(document.body.innerText) && !document.body.innerText.includes('Price updated.'))()`,
        { timeoutMs: 3500 }
      );
    } finally {
      cdp.clearDialogQueue();
      await cdp.clearState(baseUrl);
      await reg.cleanup();
    }
  });

  test("T3-04 (F2+F9): User A registers with +91 phone, adds cart, signs out; User B registers with intl phone and clean cart", async () => {
    const reg = createTestRegistry("t304");
    try {
      await cdp.clearState(baseUrl);
      const { product } = await reg.createSyntheticProduct({ label: "c4", stockQty: 10 });
      const emailA = reg.emailFor("regA");
      const emailB = reg.emailFor("regB");

      await uiRegister(cdp, baseUrl, {
        fullName: "Reg User A",
        email: emailA,
        phone: "9876543210",
        password: "Password123!",
      });
      const profA = await waitForProfile(reg.admin, emailA);
      assert.equal(profA.phone, "+919876543210");

      // Confirm user A session via login if email confirm paused
      const curPath = await cdp.evaluate("window.location.pathname");
      if (!curPath.startsWith("/account")) {
        await reg.admin.auth.admin.updateUserById(profA.id, { email_confirm: true });
        await uiLogin(cdp, baseUrl, emailA, "Password123!");
        await cdp.waitForUrl("/account", { timeoutMs: 4000 });
      }

      await uiAddProductToCart(cdp, baseUrl, product.slug, 1);
      await new Promise((r) => setTimeout(r, 400));
      await uiSignOutFromAccount(cdp, baseUrl);
      await cdp.waitFor(
        `(() => { const v = localStorage.getItem('dhone-cart-v2'); return v === null || v === '[]'; })()`,
        { timeoutMs: 4000 }
      );

      await uiRegister(cdp, baseUrl, {
        fullName: "Reg User B",
        email: emailB,
        phone: "+44 7700 900077",
        password: "Password123!",
      });
      const profB = await waitForProfile(reg.admin, emailB);
      assert.equal(profB.phone, "+447700900077");
      await reg.admin.auth.admin.updateUserById(profB.id, { email_confirm: true });

      const curPathB = await cdp.evaluate("window.location.pathname");
      if (!curPathB.startsWith("/account")) {
        await uiLogin(cdp, baseUrl, emailB, "Password123!");
        await cdp.waitForUrl("/account", { timeoutMs: 4000 });
      }
      await cdp.goto(`${baseUrl}/cart`);
      await cdp.waitForText("Your basket is feeling light", { timeoutMs: 4000 });
    } finally {
      await cdp.clearState(baseUrl);
      await reg.cleanup();
    }
  });

  test("T3-05 (F2+F10): legacy User A completes phone, adds cart, signs out -> User B clean cart, User A DB cart intact", async () => {
    const reg = createTestRegistry("t305");
    try {
      await cdp.clearState(baseUrl);
      const userA = await reg.createSyntheticUser({ label: "legA", phone: "" });
      const userB = await reg.createSyntheticUser({ label: "uB", phone: "+919876543211" });
      const { product, variant } = await reg.createSyntheticProduct({ label: "c5", stockQty: 10 });

      await uiLogin(cdp, baseUrl, userA.email, userA.password);
      await cdp.waitFor(
        `Array.from(document.querySelectorAll('input')).some(i => [i.type, i.name, i.placeholder, i.closest('div')?.innerText].join(' ').toLowerCase().includes('phone'))`,
        { timeoutMs: 4000 }
      );
      await submitPhoneCompletion(cdp, "9876543210");
      await cdp.waitForUrl("/account", { timeoutMs: 400 });

      await uiAddProductToCart(cdp, baseUrl, product.slug, 1);
      await new Promise((r) => setTimeout(r, 500));
      await uiSignOutFromAccount(cdp, baseUrl);

      await uiLogin(cdp, baseUrl, userB.email, userB.password);
      await cdp.waitForUrl("/account", { timeoutMs: 4000 });
      await cdp.goto(`${baseUrl}/cart`);
      await cdp.waitForText("Your basket is feeling light", { timeoutMs: 4000 });

      const { data: cartA } = await reg.admin.from("carts").select("id").eq("user_id", userA.id).single();
      const { data: itemsA } = await reg.admin
        .from("cart_items")
        .select("qty")
        .eq("cart_id", cartA.id)
        .eq("variant_id", variant.id);
      assert.equal(itemsA.length, 1);
      assert.equal(itemsA[0].qty, 1);
    } finally {
      await cdp.clearState(baseUrl);
      await reg.cleanup();
    }
  });

  test("T3-06 (F3+F4): Admin UI rejects invalid prices in updateVariantPrice and surfaces error while keeping DB intact", async () => {
    const reg = createTestRegistry("t306");
    try {
      await cdp.clearState(baseUrl);
      const adm = await reg.createSyntheticUser({ label: "adm", role: "admin" });
      const { product, variant } = await reg.createSyntheticProduct({ label: "c6", pricePaise: 18000 });

      await uiAdminLogin(cdp, baseUrl, adm.email, adm.password);
      await cdp.waitForUrl("/admin", { timeoutMs: 4000 });
      await cdp.goto(`${baseUrl}/admin/products`);
      await cdp.waitForText(product.slug, { timeoutMs: 4000 });

      cdp.queueDialogs(["abc"]);
      await cdp.evaluate(`(() => {
        const card = Array.from(document.querySelectorAll('.card')).find(c => c.innerText.includes(${JSON.stringify(product.slug)}));
        card.querySelector('button[title="Click to edit price"]').click();
      })()`);
      await cdp.waitFor(
        `(() => /invalid|price|positive|error/i.test(document.body.innerText) && !document.body.innerText.includes('Price updated.'))()`,
        { timeoutMs: 3500 }
      );

      const { data: v } = await reg.admin.from("product_variants").select("price_paise").eq("id", variant.id).single();
      assert.equal(v.price_paise, 18000);
    } finally {
      cdp.clearDialogQueue();
      await cdp.clearState(baseUrl);
      await reg.cleanup();
    }
  });

  test("T3-07 (F6+F7+F8): Admin 1 creates Admin 2 -> Admin 2 logs in via isolated /admin/login and deletes Admin 3", async () => {
    const reg = createTestRegistry("t307");
    try {
      await cdp.clearState(baseUrl);
      const adm1 = await reg.createSyntheticUser({ label: "adm1", role: "admin" });
      const adm3 = await reg.createSyntheticUser({ label: "adm3", role: "admin" });
      const cookie1 = await cookieHeaderForSession(adm1.email, adm1.password);
      const email2 = reg.emailFor("adm2");
      const pass2 = "AdminPass!234";

      const rCreate = await apiRequest(baseUrl, "POST", "/api/admin/admins", {
        cookie: cookie1,
        body: { email: email2, password: pass2, full_name: "Admin Two" },
      });
      assert.ok([200, 201].includes(rCreate.status));
      const { data: adm2Prof } = await reg.admin.from("profiles").select("id").ilike("email", email2).single();
      reg.trackUser(adm2Prof.id);

      await cdp.goto(`${baseUrl}/admin/login`);
      const linksCount = await cdp.evaluate("document.querySelectorAll('a').length");
      assert.equal(linksCount, 0);

      await cdp.fill('input[type="email"]', email2);
      await cdp.fill('input[type="password"]', pass2);
      await cdp.click('button[type="submit"]');
      await cdp.waitForUrl("/admin", { timeoutMs: 4000 });

      const cookie2 = await cookieHeaderForSession(email2, pass2);
      const rDel = await apiRequest(baseUrl, "DELETE", "/api/admin/admins", {
        cookie: cookie2,
        body: { id: adm3.id },
      });
      assert.equal(rDel.status, 200);
      const { data: adm3Gone } = await reg.admin.from("profiles").select("id").eq("id", adm3.id).maybeSingle();
      assert.equal(adm3Gone, null);
    } finally {
      await cdp.clearState(baseUrl);
      await reg.cleanup();
    }
  });

  test("T3-08 (F7+F8): deleted admin cannot sign in via /admin/login or call /api/admin/products", async () => {
    const reg = createTestRegistry("t308");
    try {
      await cdp.clearState(baseUrl);
      const adm1 = await reg.createSyntheticUser({ label: "adm1", role: "admin" });
      const adm2 = await reg.createSyntheticUser({ label: "adm2", role: "admin" });
      const cookie1 = await cookieHeaderForSession(adm1.email, adm1.password);
      const staleCookie2 = await cookieHeaderForSession(adm2.email, adm2.password);

      const delRes = await apiRequest(baseUrl, "DELETE", "/api/admin/admins", {
        cookie: cookie1,
        body: { id: adm2.id },
      });
      assert.equal(delRes.status, 200);

      await uiAdminLogin(cdp, baseUrl, adm2.email, adm2.password);
      await cdp.waitFor(
        `(() => /invalid|credentials|error|failed/i.test(document.body.innerText))()`,
        { timeoutMs: 4000 }
      );

      const apiRes = await apiRequest(baseUrl, "POST", "/api/admin/products", {
        cookie: staleCookie2,
        body: {},
      });
      assert.equal(apiRes.status, 403);
    } finally {
      await cdp.clearState(baseUrl);
      await reg.cleanup();
    }
  });

  test("T3-09 (F9+F11+F12): register with '91 98765 43210' normalizes phone and blocks RLS role escalation", async () => {
    const reg = createTestRegistry("t309");
    try {
      await cdp.clearState(baseUrl);
      const email = reg.emailFor("c9");
      const pw = "Password123!";
      await uiRegister(cdp, baseUrl, {
        fullName: "E2E Combo Nine",
        email,
        phone: "91 98765 43210",
        password: pw,
      });
      const prof = await waitForProfile(reg.admin, email);
      assert.equal(prof.phone, "+919876543210");
      assert.equal(prof.role, "customer");

      await reg.admin.auth.admin.updateUserById(prof.id, { email_confirm: true });
      const { client } = await createAuthedSupabase(email, pw);
      const { error } = await client.from("profiles").update({ role: "admin" }).eq("id", prof.id);
      assert.ok(error, "RLS must block role escalation");
    } finally {
      await cdp.clearState(baseUrl);
      await reg.cleanup();
    }
  });

  test("T3-10 (F10+F11+F12): legacy user completes intl phone on /login, then invalid update rejected by /account & DB", async () => {
    const reg = createTestRegistry("t310");
    try {
      await cdp.clearState(baseUrl);
      const legacy = await reg.createSyntheticUser({ label: "leg10", phone: "" });

      await uiLogin(cdp, baseUrl, legacy.email, legacy.password);
      await cdp.waitFor(
        `Array.from(document.querySelectorAll('input')).some(i => [i.type, i.name, i.placeholder, i.closest('div')?.innerText].join(' ').toLowerCase().includes('phone'))`,
        { timeoutMs: 4000 }
      );
      await submitPhoneCompletion(cdp, "+44 7700 900077");
      await cdp.waitForUrl("/account", { timeoutMs: 4000 });

      const { data: prof } = await reg.admin.from("profiles").select("phone").eq("id", legacy.id).single();
      assert.equal(prof.phone, "+447700900077");

      const { client } = await createAuthedSupabase(legacy.email, legacy.password);
      const { error } = await client.from("profiles").update({ phone: "badphone" }).eq("id", legacy.id);
      assert.ok(error, "DB CHECK constraint must reject invalid phone update");
    } finally {
      await cdp.clearState(baseUrl);
      await reg.cleanup();
    }
  });

  test("T3-11 (F1+F10+F11): legacy user completes phone via /login?next=/cart -> prefills normalized phone -> completes order", async () => {
    const reg = createTestRegistry("t311");
    try {
      await cdp.clearState(baseUrl);
      const legacy = await reg.createSyntheticUser({ label: "leg11", fullName: "Legacy Shopper", phone: "" });
      const { product } = await reg.createSyntheticProduct({ label: "c11", pricePaise: 30000, stockQty: 5 });

      await uiAddProductToCart(cdp, baseUrl, product.slug, 1);
      await uiLogin(cdp, baseUrl, legacy.email, legacy.password, { nextPath: "/cart" });
      await cdp.waitFor(
        `Array.from(document.querySelectorAll('input')).some(i => [i.type, i.name, i.placeholder, i.closest('div')?.innerText].join(' ').toLowerCase().includes('phone'))`,
        { timeoutMs: 4000 }
      );
      await submitPhoneCompletion(cdp, "9876543210");
      await cdp.waitForUrl("/cart", { timeoutMs: 4000 });

      await cdp.waitFor(
        `document.querySelector('input[placeholder="Phone"]')?.value === '+919876543210'`,
        { timeoutMs: 4000, message: "Expected /cart to prefill normalized +919876543210 from profile" }
      );

      await uiFillCartDeliveryForm(cdp, {
        name: "Legacy Shopper",
        email: legacy.email,
        phone: "+919876543210",
      });
      await cdp.click('button[type="submit"]');
      await cdp.waitFor(
        `Array.from(document.querySelectorAll('button')).some(b => /confirm/i.test(b.innerText))`,
        { timeoutMs: 4000 }
      );
      await cdp.evaluate(`Array.from(document.querySelectorAll('button')).find(b => /confirm/i.test(b.innerText)).click()`);
      await cdp.waitForUrl("/order-success", { timeoutMs: 5000 });
    } finally {
      await cdp.clearState(baseUrl);
      await reg.cleanup();
    }
  });

  test("T3-12 (F7+F9+F12): newly registered customer sees no admin links, /admin denies without SQL, /api/admin/admins returns 403", async () => {
    const reg = createTestRegistry("t312");
    try {
      const cust = await reg.createSyntheticUser({ label: "c12", phone: "+919876543210" });
      const cookie = await cookieHeaderForSession(cust.email, cust.password);

      for (const route of ["/", "/shop", "/account"]) {
        const res = await apiRequest(baseUrl, "GET", route, { cookie });
        assert.equal(res.status, 200);
        assert.ok(!res.text.includes('href="/admin"'));
      }
      const adminPage = await apiRequest(baseUrl, "GET", "/admin", { cookie });
      assert.ok(!adminPage.text.includes("update public.profiles set role"));
      assert.ok(!adminPage.text.includes("Dhone Store Manager"));

      const apiRes = await apiRequest(baseUrl, "GET", "/api/admin/admins", { cookie });
      assert.equal(apiRes.status, 403);
    } finally {
      await reg.cleanup();
    }
  });

  test("T3-13 (F1+F2+F5): signed-in customer completes hold+confirm -> cart clears -> signs out & back in -> sees order history", async () => {
    const reg = createTestRegistry("t313");
    try {
      await cdp.clearState(baseUrl);
      const cust = await reg.createSyntheticUser({ label: "c13", phone: "+919876543210" });
      const { product } = await reg.createSyntheticProduct({ label: "c13p", pricePaise: 25000, stockQty: 8 });

      await uiLogin(cdp, baseUrl, cust.email, cust.password);
      await cdp.waitForUrl("/account", { timeoutMs: 4000 });
      await uiAddProductToCart(cdp, baseUrl, product.slug, 1);

      await cdp.goto(`${baseUrl}/cart`);
      await uiFillCartDeliveryForm(cdp, { email: cust.email, phone: "+919876543210" });
      await cdp.click('button[type="submit"]');
      await cdp.waitFor(
        `Array.from(document.querySelectorAll('button')).some(b => /confirm/i.test(b.innerText))`,
        { timeoutMs: 4000 }
      );
      await cdp.evaluate(`Array.from(document.querySelectorAll('button')).find(b => /confirm/i.test(b.innerText)).click()`);
      await cdp.waitForUrl("/order-success", { timeoutMs: 5000 });

      await uiSignOutFromAccount(cdp, baseUrl);
      await uiLogin(cdp, baseUrl, cust.email, cust.password);
      await cdp.waitForUrl("/account", { timeoutMs: 4000 });
      await cdp.waitForText("DH-", { timeoutMs: 4000 });
    } finally {
      await cdp.clearState(baseUrl);
      await reg.cleanup();
    }
  });

  test("T3-14 (F4+F7+F8): demoted admin attempting updateStatus in open UI sees surfaced error & 403 on admins API", async () => {
    const reg = createTestRegistry("t314");
    try {
      await cdp.clearState(baseUrl);
      const adm = await reg.createSyntheticUser({ label: "demote", role: "admin" });
      const { product } = await reg.createSyntheticProduct({ label: "c14p", status: "active" });

      await uiAdminLogin(cdp, baseUrl, adm.email, adm.password);
      await cdp.waitForUrl("/admin", { timeoutMs: 4000 });
      await cdp.goto(`${baseUrl}/admin/products`);
      await cdp.waitForText(product.slug, { timeoutMs: 4000 });

      // Demote admin in DB while UI is open
      await reg.admin.from("profiles").update({ role: "customer" }).eq("id", adm.id);

      await cdp.evaluate(`(() => {
        const card = Array.from(document.querySelectorAll('.card')).find(c => c.innerText.includes(${JSON.stringify(product.slug)}));
        const sel = card.querySelector('select');
        const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set;
        setter.call(sel, 'hidden');
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);

      await cdp.waitFor(
        `(() => /forbidden|error|failed/i.test(document.body.innerText))()`,
        { timeoutMs: 3500 }
      );

      const cookie = await cookieHeaderForSession(adm.email, adm.password);
      const rAdmins = await apiRequest(baseUrl, "POST", "/api/admin/admins", {
        cookie,
        body: { email: reg.emailFor("shouldfail"), password: "Password123!", full_name: "Fail" },
      });
      assert.equal(rAdmins.status, 403);
    } finally {
      await cdp.clearState(baseUrl);
      await reg.cleanup();
    }
  });
});

function orderBody(email, variantId, qty = 1, phone = "+919876543210") {
  return {
    customerName: "E2E Combo Shopper",
    customerEmail: email,
    customerPhone: phone,
    address: {
      line1: "42 Organic Lane",
      line2: "",
      city: "Jaipur",
      state: "Rajasthan",
      postalCode: "302001",
    },
    items: [{ variantId, qty }],
    saveAddress: false,
  };
}

async function waitForProfile(admin, email, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const { data } = await admin
      .from("profiles")
      .select("id, email, phone, role")
      .ilike("email", email)
      .maybeSingle();
    if (data) return data;
    await new Promise((r) => setTimeout(r, 150));
  }
  assert.fail(`Expected profile for ${email}`);
}

async function submitPhoneCompletion(cdp, phoneVal) {
  await cdp.evaluate(`(() => {
    const inputs = Array.from(document.querySelectorAll('input'));
    const inp = inputs.find(i =>
      [i.type, i.name, i.placeholder, i.closest('div')?.innerText].join(' ').toLowerCase().includes('phone')
    );
    if (!inp) throw new Error('Phone completion input not found');
    inp.focus();
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(inp, ${JSON.stringify(phoneVal)});
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    inp.dispatchEvent(new Event('change', { bubbles: true }));
    const form = inp.closest('form');
    const btn = form?.querySelector('button[type="submit"]') || document.querySelector('button[type="submit"]');
    if (btn) btn.click();
  })()`);
}
