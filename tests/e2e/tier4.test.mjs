import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import {
  apiRequest,
  parseRupeesToPaise,
  uiAddProductToCart,
  uiAdminLogin,
  uiFillCartDeliveryForm,
  uiLogin,
  uiRegister,
  uiSignOutFromAccount,
} from "./helpers/actions.mjs";
import { launchCdpBrowser } from "./helpers/cdp.mjs";
import { getRequiredEnv } from "./helpers/env.mjs";
import { ensureBaseUrl, startNextServer } from "./helpers/server.mjs";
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

describe("Tier 4 — Real-World End-to-End Application Scenarios (T4-01 .. T4-06)", () => {
  test("T4-01: New Shopper End-to-End Journey (/register +91 -> shop -> cart hold/confirm -> order-success -> account RLS)", async () => {
    const reg = createTestRegistry("t401");
    try {
      await cdp.clearState(baseUrl);
      const { product, variant } = await reg.createSyntheticProduct({
        label: "j1",
        name: "E2E Journey Honey",
        pricePaise: 32000,
        stockQty: 10,
      });
      const email = reg.emailFor("shopper1");
      const pw = "Password123!";

      await uiRegister(cdp, baseUrl, {
        fullName: "Journey Shopper",
        email,
        phone: "98765-43210",
        password: pw,
      });

      const prof = await waitForProfile(reg.admin, email);
      assert.equal(prof.phone, "+919876543210");
      assert.equal(prof.role, "customer");
      await reg.admin.auth.admin.updateUserById(prof.id, { email_confirm: true });

      const cur = await cdp.evaluate("window.location.pathname");
      if (!cur.startsWith("/account")) {
        await uiLogin(cdp, baseUrl, email, pw);
        await cdp.waitForUrl("/account", { timeoutMs: 4000 });
      }

      // Check storefront has no admin links
      await cdp.goto(`${baseUrl}/shop`);
      const hasAdminLink = await cdp.evaluate(`Boolean(document.querySelector('a[href="/admin"]'))`);
      assert.equal(hasAdminLink, false);

      await uiAddProductToCart(cdp, baseUrl, product.slug, 2);
      await cdp.goto(`${baseUrl}/cart`);
      await cdp.waitForText("Order summary", { timeoutMs: 4000 });

      const uiTotal = await cdp.evaluate(`(() => {
        const dt = Array.from(document.querySelectorAll('dl dt')).find(d => d.innerText.trim() === 'Total');
        return dt?.nextElementSibling?.innerText?.trim() || '';
      })()`);
      assert.ok((parseRupeesToPaise(uiTotal) ?? 0) >= 64000);

      await uiFillCartDeliveryForm(cdp, {
        name: "Journey Shopper",
        email,
        phone: "+919876543210",
      });
      await cdp.click('button[type="submit"]');

      // Hold created -> confirm step shown before /order-success
      await cdp.waitFor(
        `Array.from(document.querySelectorAll('button')).some(b => /confirm/i.test(b.innerText))`,
        { timeoutMs: 4000 }
      );
      const { data: vDuringHold } = await reg.admin
        .from("product_variants")
        .select("stock_qty")
        .eq("id", variant.id)
        .single();
      assert.equal(vDuringHold.stock_qty, 8);

      await cdp.evaluate(`Array.from(document.querySelectorAll('button')).find(b => /confirm/i.test(b.innerText)).click()`);
      await cdp.waitForUrl("/order-success", { timeoutMs: 5000 });

      const successHtml = await cdp.evaluate("document.body.innerHTML");
      assert.ok(!successHtml.includes("/admin/orders"), "/order-success must not leak /admin/orders");

      await cdp.goto(`${baseUrl}/account`);
      await cdp.waitForText("DH-", { timeoutMs: 4000 });

      // Verify RLS blocks role escalation
      const { client } = await createAuthedSupabase(email, pw);
      const { error: escErr } = await client.from("profiles").update({ role: "admin" }).eq("id", prof.id);
      assert.ok(escErr);
    } finally {
      await cdp.clearState(baseUrl);
      await reg.cleanup();
    }
  });

  test("T4-02: Legacy Customer Migration & Repeat Sign-In (empty phone -> completion -> repeat skips prompt)", async () => {
    const reg = createTestRegistry("t402");
    try {
      await cdp.clearState(baseUrl);
      const legacy = await reg.createSyntheticUser({ label: "legj2", phone: "" });

      await uiLogin(cdp, baseUrl, legacy.email, legacy.password);
      await cdp.waitFor(
        `Array.from(document.querySelectorAll('input')).some(i => [i.type, i.name, i.placeholder, i.closest('div')?.innerText].join(' ').toLowerCase().includes('phone'))`,
        { timeoutMs: 4000 }
      );

      // Invalid rejected
      await submitCompletionPhone(cdp, "12345");
      await cdp.waitFor(
        `(() => /phone|invalid|valid/i.test(document.body.innerText))()`,
        { timeoutMs: 3000 }
      );

      // Valid accepted
      await submitCompletionPhone(cdp, "09876543210");
      await cdp.waitForUrl("/account", { timeoutMs: 4000 });

      const { data: rows } = await reg.admin.from("profiles").select("id, phone").ilike("email", legacy.email);
      assert.equal(rows.length, 1);
      assert.equal(rows[0].phone, "+919876543210");

      await uiSignOutFromAccount(cdp, baseUrl);
      await uiLogin(cdp, baseUrl, legacy.email, legacy.password);
      await cdp.waitForUrl("/account", { timeoutMs: 4000 });
    } finally {
      await cdp.clearState(baseUrl);
      await reg.cleanup();
    }
  });

  test("T4-03: Isolated Admin Lifecycle & Product/Order Management", async () => {
    const reg = createTestRegistry("t403");
    try {
      await cdp.clearState(baseUrl);
      const adm1 = await reg.createSyntheticUser({ label: "adm1", role: "admin" });
      const adm3 = await reg.createSyntheticUser({ label: "adm3", role: "admin" });

      // Isolated /admin/login check
      await cdp.goto(`${baseUrl}/admin/login`);
      const isolation = await cdp.evaluate(`({
        links: document.querySelectorAll('a').length,
        headers: document.querySelectorAll('header').length,
        footers: document.querySelectorAll('footer').length,
      })`);
      assert.equal(isolation.links, 0);
      assert.equal(isolation.headers, 0);
      assert.equal(isolation.footers, 0);

      await cdp.fill('input[type="email"]', adm1.email);
      await cdp.fill('input[type="password"]', adm1.password);
      await cdp.click('button[type="submit"]');
      await cdp.waitForUrl("/admin", { timeoutMs: 4000 });

      // Create Admin 2 via /admin/admins
      const email2 = reg.emailFor("adm2");
      const pass2 = "AdminPass!234";
      await cdp.goto(`${baseUrl}/admin/admins`);
      await cdp.waitForText(adm1.email, { timeoutMs: 4000 });
      await cdp.fill('input[type="email"]', email2);
      await cdp.fill('input[type="password"]', pass2);
      await cdp.evaluate(`(() => {
        const inp = Array.from(document.querySelectorAll('input[type="text"], input:not([type])')).find(i => /name/i.test(i.placeholder || ''));
        if (inp) {
          const s = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
          s.call(inp, 'Lifecycle Admin 2');
          inp.dispatchEvent(new Event('input', { bubbles: true }));
          inp.dispatchEvent(new Event('change', { bubbles: true }));
        }
      })()`);
      await cdp.click('button[type="submit"]');
      await cdp.waitForText(email2, { timeoutMs: 4000 });

      // Sign in as Admin 2 on fresh browser state
      await cdp.clearState(baseUrl);
      await uiAdminLogin(cdp, baseUrl, email2, pass2);
      await cdp.waitForUrl("/admin", { timeoutMs: 4000 });

      // Admin 2 manages products: invalid price rejected, valid product created, failed status surfaced
      await cdp.goto(`${baseUrl}/admin/products`);
      await cdp.clickButtonText("+ New product");
      const slug = reg.slugFor("j3prod");
      const sku = reg.skuFor("j3prod");
      await cdp.fill('input[placeholder="Product name"]', "E2E Lifecycle Ghee");
      await cdp.fill('input[placeholder*="Slug"]', slug);
      await cdp.fill('input[placeholder*="Initial SKU"]', sku);
      await cdp.fill('input[placeholder*="Unit"]', "500 ml");
      await cdp.fill('input[placeholder*="Price in"]', "250");
      await cdp.fill('input[placeholder="Initial stock"]', "10");
      await cdp.clickButtonText("Create product");
      await cdp.waitForText("Product created.", { timeoutMs: 4000 });

      // Test error surfacing on updateStatus
      await cdp.setInterceptions([
        {
          match: ({ url, method }) => url.includes("/api/admin/products") && method === "PATCH",
          once: true,
          status: 500,
          body: { error: "Simulated DB error" },
        },
      ]);
      await cdp.evaluate(`(() => {
        const card = Array.from(document.querySelectorAll('.card')).find(c => c.innerText.includes(${JSON.stringify(slug)}));
        const sel = card.querySelector('select');
        const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set;
        setter.call(sel, 'hidden');
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      await cdp.waitForText("Simulated DB error", { timeoutMs: 3500 });
      await cdp.clearInterceptions();

      // Self-delete blocked (400), disposable Admin 3 delete succeeds (200)
      const cookie2 = await cookieHeaderForSession(email2, pass2);
      const { data: adm2Prof } = await reg.admin.from("profiles").select("id").ilike("email", email2).single();
      reg.trackUser(adm2Prof.id);

      const selfDel = await apiRequest(baseUrl, "DELETE", "/api/admin/admins", {
        cookie: cookie2,
        body: { id: adm2Prof.id },
      });
      assert.equal(selfDel.status, 400);

      const dispDel = await apiRequest(baseUrl, "DELETE", "/api/admin/admins", {
        cookie: cookie2,
        body: { id: adm3.id },
      });
      assert.equal(dispDel.status, 200);
    } finally {
      await cdp.clearInterceptions();
      await cdp.clearState(baseUrl);
      await reg.cleanup();
    }
  });

  test("T4-04: Shared-Device Multi-User Cart Isolation", async () => {
    const reg = createTestRegistry("t404");
    try {
      await cdp.clearState(baseUrl);
      const userA = await reg.createSyntheticUser({ label: "sharedA", phone: "+919876543210" });
      const userB = await reg.createSyntheticUser({ label: "sharedB", phone: "+919876543211" });
      const { product } = await reg.createSyntheticProduct({
        label: "shared",
        name: "E2E Shared Device Dal",
        stockQty: 10,
      });

      await uiLogin(cdp, baseUrl, userA.email, userA.password);
      await cdp.waitForUrl("/account", { timeoutMs: 4000 });
      await uiAddProductToCart(cdp, baseUrl, product.slug, 2);
      await new Promise((r) => setTimeout(r, 500));

      await uiSignOutFromAccount(cdp, baseUrl);
      await cdp.waitFor(
        `(() => { const v = localStorage.getItem('dhone-cart-v2'); return v === null || v === '[]'; })()`,
        { timeoutMs: 4000 }
      );

      await uiLogin(cdp, baseUrl, userB.email, userB.password);
      await cdp.waitForUrl("/account", { timeoutMs: 4000 });
      await cdp.goto(`${baseUrl}/cart`);
      await cdp.waitForText("Your basket is feeling light", { timeoutMs: 4000 });
      await uiSignOutFromAccount(cdp, baseUrl);

      await uiLogin(cdp, baseUrl, userA.email, userA.password);
      await cdp.waitForUrl("/account", { timeoutMs: 4000 });
      await cdp.goto(`${baseUrl}/cart`);
      await cdp.waitForText("E2E Shared Device Dal", { timeoutMs: 4000 });
    } finally {
      await cdp.clearState(baseUrl);
      await reg.cleanup();
    }
  });

  test("T4-05: Guest Checkout Abuse Protection & Hold Expiry (isolated ephemeral server)", async () => {
    const reg = createTestRegistry("t405");
    const isolatedSrv = await startNextServer();
    try {
      const { variant } = await reg.createSyntheticProduct({
        label: "abuse",
        pricePaise: 20000,
        stockQty: 10,
      });

      const rBadPh = await apiRequest(isolatedSrv.baseUrl, "POST", "/api/orders", {
        body: orderBody(reg.emailFor("g1"), variant.id, 1, "abc"),
      });
      if (rBadPh.json?.orderId) reg.trackOrder(rBadPh.json.orderId);
      assert.equal(rBadPh.status, 400);

      const rOverQty = await apiRequest(isolatedSrv.baseUrl, "POST", "/api/orders", {
        body: orderBody(reg.emailFor("g2"), variant.id, 25),
      });
      if (rOverQty.json?.orderId) reg.trackOrder(rOverQty.json.orderId);
      assert.equal(rOverQty.status, 400);

      const rHold = await apiRequest(isolatedSrv.baseUrl, "POST", "/api/orders", {
        body: orderBody(reg.emailFor("g3"), variant.id, 3),
      });
      if (rHold.json?.orderId) reg.trackOrder(rHold.json.orderId);
      assert.ok([200, 201].includes(rHold.status));
      assert.equal(rHold.json?.status, "pending_payment");

      // Expire hold
      const { error: expErr } = await reg.admin
        .from("orders")
        .update({ hold_expires_at: new Date(Date.now() - 120_000).toISOString() })
        .eq("id", rHold.json.orderId);
      assert.ok(!expErr, expErr?.message);

      const rConfirmExp = await apiRequest(isolatedSrv.baseUrl, "POST", "/api/orders/confirm", {
        body: { orderId: rHold.json.orderId, orderNumber: rHold.json.orderNumber },
      });
      assert.ok([400, 409, 410].includes(rConfirmExp.status));

      // Reclaim all 10 units
      const rReclaim = await apiRequest(isolatedSrv.baseUrl, "POST", "/api/orders", {
        body: orderBody(reg.emailFor("g4"), variant.id, 10),
      });
      if (rReclaim.json?.orderId) reg.trackOrder(rReclaim.json.orderId);
      assert.ok([200, 201].includes(rReclaim.status));

      // Rapid burst triggers 429
      let got429 = false;
      for (let i = 0; i < 15; i++) {
        const rBurst = await apiRequest(isolatedSrv.baseUrl, "POST", "/api/orders", {
          headers: { "x-forwarded-for": "198.51.100.88" },
          body: orderBody(reg.emailFor(`burst_${i}`), variant.id, 1),
        });
        if (rBurst.json?.orderId) reg.trackOrder(rBurst.json.orderId);
        if (rBurst.status === 429) {
          got429 = true;
          break;
        }
      }
      assert.ok(got429, "Expected 429 rate-limit during guest abuse burst");
    } finally {
      await isolatedSrv.stop();
      await reg.cleanup();
    }
  });

  test("T4-06: Adversarial Non-Admin Security & RLS Boundary Journey", async () => {
    const reg = createTestRegistry("t406");
    try {
      await cdp.clearState(baseUrl);
      const custA = await reg.createSyntheticUser({ label: "advA", phone: "+919876543210" });
      const custB = await reg.createSyntheticUser({ label: "advB", fullName: "Cust B", phone: "+919876543211" });
      const cookieA = await cookieHeaderForSession(custA.email, custA.password);

      // 1. Anon checks
      const rSuccess = await apiRequest(baseUrl, "GET", "/order-success?order=DH-10001&email=failed");
      assert.ok(!rSuccess.text.includes("/admin/orders"));
      const rAdminAnon = await apiRequest(baseUrl, "GET", "/admin");
      assert.ok([302, 307, 308].includes(rAdminAnon.status));
      assert.equal((await apiRequest(baseUrl, "GET", "/api/admin/admins")).status, 403);

      // 2. Customer A tries /admin/login -> rejected & signed out
      await uiAdminLogin(cdp, baseUrl, custA.email, custA.password);
      await cdp.waitFor(
        `(() => /does not have admin|unauthorized|denied|admin access/i.test(document.body.innerText))()`,
        { timeoutMs: 4000 }
      );
      await cdp.goto(`${baseUrl}/account`);
      await cdp.waitForUrl("/login", { timeoutMs: 4000 });

      // 3. Customer A cookie vs /admin & /api/admin/*
      const rAdminCust = await apiRequest(baseUrl, "GET", "/admin", { cookie: cookieA });
      assert.ok(!rAdminCust.text.includes("update public.profiles set role"));
      assert.ok(!rAdminCust.text.includes("Dhone Store Manager"));
      assert.equal((await apiRequest(baseUrl, "GET", "/api/admin/admins", { cookie: cookieA })).status, 403);
      assert.equal((await apiRequest(baseUrl, "POST", "/api/admin/products", { cookie: cookieA, body: {} })).status, 403);

      // 4. Direct Supabase RLS / constraint attacks
      const { client } = await createAuthedSupabase(custA.email, custA.password);
      const { error: roleErr } = await client.from("profiles").update({ role: "admin" }).eq("id", custA.id);
      assert.ok(roleErr);
      const { data: readB } = await client.from("profiles").select("*").eq("id", custB.id);
      assert.equal(readB?.length ?? 0, 0);
      const { error: badPhoneErr } = await client.from("profiles").update({ phone: "not-e164" }).eq("id", custA.id);
      assert.ok(badPhoneErr);
    } finally {
      await cdp.clearState(baseUrl);
      await reg.cleanup();
    }
  });
});

function orderBody(email, variantId, qty = 1, phone = "+919876543210") {
  return {
    customerName: "E2E Journey User",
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

async function submitCompletionPhone(cdp, phoneVal) {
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
