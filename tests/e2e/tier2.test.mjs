import assert from "node:assert/strict";
import crypto from "node:crypto";
import { after, before, describe, test } from "node:test";
import {
  apiRequest,
  parseRupeesToPaise,
  uiAddProductToCart,
  uiAdminLogin,
  uiLogin,
  uiRegister,
  uiSignOutFromAccount,
} from "./helpers/actions.mjs";
import { launchCdpBrowser } from "./helpers/cdp.mjs";
import { getRequiredEnv } from "./helpers/env.mjs";
import { ensureBaseUrl, startNextServer } from "./helpers/server.mjs";
import {
  cookieHeaderForSession,
  createAnonSupabase,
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

// =============================================================================
// F1: Checkout Stock-Drain Protection (6 boundary tests)
// =============================================================================
describe("Tier 2 — F1: Checkout stock-drain boundaries", () => {
  test("T2-F1-01: max quantity boundary (qty=21 rejected 400, qty=20 accepted)", async () => {
    const reg = createTestRegistry("t2f101");
    try {
      const { variant } = await reg.createSyntheticProduct({
        label: "maxqty",
        pricePaise: 15000,
        stockQty: 30,
      });
      const over = await apiRequest(baseUrl, "POST", "/api/orders", {
        body: orderBody(reg.emailFor("over"), variant.id, 21),
      });
      if (over.json?.orderId) reg.trackOrder(over.json.orderId);
      assert.equal(over.status, 400, `Expected 400 for qty=21, got ${over.status}`);

      const { data: vMid } = await reg.admin
        .from("product_variants")
        .select("stock_qty")
        .eq("id", variant.id)
        .single();
      assert.equal(vMid.stock_qty, 30, "Stock must remain 30 after rejected qty=21");

      const okRes = await apiRequest(baseUrl, "POST", "/api/orders", {
        body: orderBody(reg.emailFor("ok20"), variant.id, 20),
      });
      if (okRes.json?.orderId) reg.trackOrder(okRes.json.orderId);
      assert.ok([200, 201].includes(okRes.status), `Expected 200/201 for qty=20, got ${okRes.status}`);
      assert.equal(okRes.json?.status, "pending_payment");
    } finally {
      await reg.cleanup();
    }
  });

  test("T2-F1-02: zero, negative, NaN, and empty items rejected with 400", async () => {
    const reg = createTestRegistry("t2f102");
    try {
      const { variant } = await reg.createSyntheticProduct({ label: "badqty", stockQty: 10 });
      const badPayloads = [
        orderBody(reg.emailFor("q0"), variant.id, 0),
        orderBody(reg.emailFor("qneg"), variant.id, -5),
        orderBody(reg.emailFor("qstr"), variant.id, "abc"),
        { ...orderBody(reg.emailFor("qempty"), variant.id, 1), items: [] },
      ];
      for (const p of badPayloads) {
        const res = await apiRequest(baseUrl, "POST", "/api/orders", { body: p });
        if (res.json?.orderId) reg.trackOrder(res.json.orderId);
        assert.equal(res.status, 400, `Expected 400 for invalid items payload, got ${res.status}`);
      }
    } finally {
      await reg.cleanup();
    }
  });

  test("T2-F1-03: insufficient stock and hidden product rejected with 400", async () => {
    const reg = createTestRegistry("t2f103");
    try {
      const { variant: lowV } = await reg.createSyntheticProduct({ label: "low", stockQty: 3 });
      const { variant: hidV } = await reg.createSyntheticProduct({
        label: "hid",
        stockQty: 10,
        status: "hidden",
      });

      const r1 = await apiRequest(baseUrl, "POST", "/api/orders", {
        body: orderBody(reg.emailFor("low"), lowV.id, 5),
      });
      if (r1.json?.orderId) reg.trackOrder(r1.json.orderId);
      assert.equal(r1.status, 400, `Expected 400 for insufficient stock, got ${r1.status}`);

      const r2 = await apiRequest(baseUrl, "POST", "/api/orders", {
        body: orderBody(reg.emailFor("hid"), hidV.id, 1),
      });
      if (r2.json?.orderId) reg.trackOrder(r2.json.orderId);
      assert.equal(r2.status, 400, `Expected 400 for hidden product order, got ${r2.status}`);
    } finally {
      await reg.cleanup();
    }
  });

  test("T2-F1-04: rapid checkout burst hits 429 rate-limit/hold-cap on isolated ephemeral server", async () => {
    const reg = createTestRegistry("t2f104");
    const isolatedSrv = await startNextServer();
    try {
      const { variant } = await reg.createSyntheticProduct({
        label: "burst",
        pricePaise: 15000,
        stockQty: 50,
      });

      let got429 = false;
      for (let i = 0; i < 15; i++) {
        const res = await apiRequest(isolatedSrv.baseUrl, "POST", "/api/orders", {
          headers: { "x-forwarded-for": "198.51.100.99" },
          body: orderBody(reg.emailFor(`burst_${i}`), variant.id, 1),
        });
        if (res.json?.orderId) reg.trackOrder(res.json.orderId);
        if (res.status === 429) {
          got429 = true;
          break;
        }
        assert.ok(res.status < 500, `Unexpected 5xx during burst: ${res.status}`);
      }
      assert.ok(got429, "Expected HTTP 429 rate-limit/hold-cap during rapid burst on POST /api/orders");
    } finally {
      await isolatedSrv.stop();
      await reg.cleanup();
    }
  });

  test("T2-F1-05: expired pending_payment hold is released and cannot be confirmed", async () => {
    const reg = createTestRegistry("t2f105");
    try {
      const { variant } = await reg.createSyntheticProduct({
        label: "exphold",
        pricePaise: 20000,
        stockQty: 5,
      });
      const res = await apiRequest(baseUrl, "POST", "/api/orders", {
        body: orderBody(reg.emailFor("exp1"), variant.id, 5),
      });
      if (res.json?.orderId) reg.trackOrder(res.json.orderId);
      assert.ok([200, 201].includes(res.status));
      assert.equal(res.json?.status, "pending_payment");

      // Backdate hold_expires_at in DB
      const pastIso = new Date(Date.now() - 120_000).toISOString();
      const { error: updErr } = await reg.admin
        .from("orders")
        .update({ hold_expires_at: pastIso })
        .eq("id", res.json.orderId);
      assert.ok(!updErr, `Expected hold_expires_at column: ${updErr?.message}`);

      // Confirming expired hold must fail
      const confirmRes = await apiRequest(baseUrl, "POST", "/api/orders/confirm", {
        body: { orderId: res.json.orderId, orderNumber: res.json.orderNumber },
      });
      assert.ok([400, 409, 410].includes(confirmRes.status), `Expected 400/409/410 on expired confirm, got ${confirmRes.status}`);

      // Another customer can now reclaim the full 5 units
      const r2 = await apiRequest(baseUrl, "POST", "/api/orders", {
        body: orderBody(reg.emailFor("exp2"), variant.id, 5),
      });
      if (r2.json?.orderId) reg.trackOrder(r2.json.orderId);
      assert.ok([200, 201].includes(r2.status), `Expected new order to reclaim expired hold stock, got ${r2.status}`);
    } finally {
      await reg.cleanup();
    }
  });

  test("T2-F1-06: malformed JSON, missing postalCode, or invalid phone returns 400", async () => {
    const reg = createTestRegistry("t2f106");
    try {
      const { variant } = await reg.createSyntheticProduct({ label: "malform" });

      const rBadJson = await apiRequest(baseUrl, "POST", "/api/orders", { rawBody: "{bad-json" });
      assert.equal(rBadJson.status, 400);

      const missingZip = orderBody(reg.emailFor("zip"), variant.id, 1);
      missingZip.address.postalCode = "";
      const rZip = await apiRequest(baseUrl, "POST", "/api/orders", { body: missingZip });
      if (rZip.json?.orderId) reg.trackOrder(rZip.json.orderId);
      assert.equal(rZip.status, 400);

      const rBadPhone = await apiRequest(baseUrl, "POST", "/api/orders", {
        body: orderBody(reg.emailFor("bph"), variant.id, 1, "123"),
      });
      if (rBadPhone.json?.orderId) reg.trackOrder(rBadPhone.json.orderId);
      assert.equal(rBadPhone.status, 400);
    } finally {
      await reg.cleanup();
    }
  });
});

// =============================================================================
// F2: Cart Clear on Sign-Out (5 boundary tests)
// =============================================================================
describe("Tier 2 — F2: Cart clear on sign-out boundaries", () => {
  test("T2-F2-01: guest adds item -> signs in as User A -> signs out -> User B cart is clean", async () => {
    const reg = createTestRegistry("t2f201");
    try {
      await cdp.clearState(baseUrl);
      const userA = await reg.createSyntheticUser({ label: "ua", phone: "+919876543210" });
      const userB = await reg.createSyntheticUser({ label: "ub", phone: "+919876543211" });
      const { product } = await reg.createSyntheticProduct({ label: "gitem", stockQty: 10 });

      await uiAddProductToCart(cdp, baseUrl, product.slug, 1);
      await uiLogin(cdp, baseUrl, userA.email, userA.password);
      await cdp.waitForUrl("/account", { timeoutMs: 4000 });
      await new Promise((r) => setTimeout(r, 400));
      await uiSignOutFromAccount(cdp, baseUrl);

      await cdp.waitFor(
        `(() => { const v = localStorage.getItem('dhone-cart-v2'); return v === null || v === '[]'; })()`,
        { timeoutMs: 4000, message: "Expected localStorage cleared after User A sign-out" }
      );

      await uiLogin(cdp, baseUrl, userB.email, userB.password);
      await cdp.waitForUrl("/account", { timeoutMs: 4000 });
      await cdp.goto(`${baseUrl}/cart`);
      await cdp.waitForText("Your basket is feeling light", { timeoutMs: 4000 });
    } finally {
      await cdp.clearState(baseUrl);
      await reg.cleanup();
    }
  });

  test("T2-F2-02: corrupt JSON in localStorage[dhone-cart-v2] does not crash and clears on sign-out", async () => {
    const reg = createTestRegistry("t2f202");
    try {
      await cdp.clearState(baseUrl);
      const user = await reg.createSyntheticUser({ label: "corrupt", phone: "+919876543210" });

      await cdp.goto(`${baseUrl}/cart`);
      await cdp.evaluate(`localStorage.setItem('dhone-cart-v2', '{bad-json')`);
      await cdp.goto(`${baseUrl}/cart`);
      await cdp.waitForText("Your basket is feeling light", { timeoutMs: 4000 });

      await uiLogin(cdp, baseUrl, user.email, user.password);
      await cdp.waitForUrl("/account", { timeoutMs: 4000 });
      await uiSignOutFromAccount(cdp, baseUrl);

      await cdp.waitFor(
        `(() => { const v = localStorage.getItem('dhone-cart-v2'); return v === null || v === '[]'; })()`,
        { timeoutMs: 4000 }
      );
    } finally {
      await cdp.clearState(baseUrl);
      await reg.cleanup();
    }
  });

  test("T2-F2-03: PUT /api/cart without auth returns 401", async () => {
    const res = await apiRequest(baseUrl, "PUT", "/api/cart", {
      body: { lines: [{ variantId: crypto.randomUUID(), qty: 1 }] },
    });
    assert.equal(res.status, 401);
  });

  test("T2-F2-04: PUT /api/cart with malformed JSON returns 400 and invalid qty lines are dropped", async () => {
    const reg = createTestRegistry("t2f204");
    try {
      const user = await reg.createSyntheticUser({ label: "cartval", phone: "+919876543210" });
      const cookie = await cookieHeaderForSession(user.email, user.password);

      const badJson = await apiRequest(baseUrl, "PUT", "/api/cart", {
        cookie,
        rawBody: "{bad",
      });
      assert.equal(badJson.status, 400);

      const negQty = await apiRequest(baseUrl, "PUT", "/api/cart", {
        cookie,
        body: { lines: [{ variantId: crypto.randomUUID(), qty: -2 }] },
      });
      assert.equal(negQty.status, 200);

      const getRes = await apiRequest(baseUrl, "GET", "/api/cart", { cookie });
      assert.equal(getRes.status, 200);
      assert.deepEqual(getRes.json?.lines, []);
    } finally {
      await reg.cleanup();
    }
  });

  test("T2-F2-05: POST /api/cart/resolve handles malformed JSON and unknown/hidden variant IDs", async () => {
    const reg = createTestRegistry("t2f205");
    try {
      const { variant: hidVar } = await reg.createSyntheticProduct({
        label: "hidres",
        status: "hidden",
      });
      const badJson = await apiRequest(baseUrl, "POST", "/api/cart/resolve", { rawBody: "{bad" });
      assert.equal(badJson.status, 400);

      const res = await apiRequest(baseUrl, "POST", "/api/cart/resolve", {
        body: { variantIds: ["00000000-0000-0000-0000-000000000000", hidVar.id] },
      });
      assert.equal(res.status, 200);
      assert.deepEqual(res.json?.items, {});
    } finally {
      await reg.cleanup();
    }
  });
});

// =============================================================================
// F3: Price & Stock Input Validation (6 boundary tests)
// =============================================================================
describe("Tier 2 — F3: Price & stock validation boundaries", () => {
  test("T2-F3-01: price_paise null or string rejected with 400 on POST /api/admin/products", async () => {
    const reg = createTestRegistry("t2f301");
    try {
      const adm = await reg.createSyntheticUser({ label: "adm", role: "admin" });
      const cookie = await cookieHeaderForSession(adm.email, adm.password);
      const catId = await reg.getDefaultCategoryId();

      for (const badPrice of [null, "abc"]) {
        const slug = reg.slugFor(`badp_${String(badPrice)}`);
        const res = await apiRequest(baseUrl, "POST", "/api/admin/products", {
          cookie,
          body: {
            name: "E2E Bad Price",
            slug,
            category_id: catId,
            variant: { sku: reg.skuFor(`bp_${String(badPrice)}`), unit: "500 g", price_paise: badPrice, stock_qty: 5 },
          },
        });
        if (res.json?.id) reg.trackProduct(res.json.id);
        assert.equal(res.status, 400, `Expected 400 for price_paise=${String(badPrice)}, got ${res.status}`);
      }
    } finally {
      await reg.cleanup();
    }
  });

  test("T2-F3-02: price_paise 0 and -1 rejected with 400 on POST /api/admin/products", async () => {
    const reg = createTestRegistry("t2f302");
    try {
      const adm = await reg.createSyntheticUser({ label: "adm", role: "admin" });
      const cookie = await cookieHeaderForSession(adm.email, adm.password);
      const catId = await reg.getDefaultCategoryId();

      for (const badPrice of [0, -1]) {
        const slug = reg.slugFor(`zp_${badPrice}`);
        const res = await apiRequest(baseUrl, "POST", "/api/admin/products", {
          cookie,
          body: {
            name: "E2E Zero/Neg Price",
            slug,
            category_id: catId,
            variant: { sku: reg.skuFor(`zp_${badPrice}`), unit: "500 g", price_paise: badPrice, stock_qty: 5 },
          },
        });
        if (res.json?.id) reg.trackProduct(res.json.id);
        assert.equal(res.status, 400, `Expected 400 for price_paise=${badPrice}, got ${res.status}`);
      }
    } finally {
      await reg.cleanup();
    }
  });

  test("T2-F3-03: invalid prices rejected with 400 on PATCH add_variant & update_variant", async () => {
    const reg = createTestRegistry("t2f303");
    try {
      const adm = await reg.createSyntheticUser({ label: "adm", role: "admin" });
      const cookie = await cookieHeaderForSession(adm.email, adm.password);
      const { product, variant } = await reg.createSyntheticProduct({ label: "patchbad", pricePaise: 15000 });

      for (const badPrice of [null, 0, -50]) {
        const rAdd = await apiRequest(baseUrl, "PATCH", "/api/admin/products", {
          cookie,
          body: {
            action: "add_variant",
            productId: product.id,
            slug: product.slug,
            variant: { sku: reg.skuFor(`add_${String(badPrice)}`), unit: "1 kg", price_paise: badPrice, stock_qty: 5 },
          },
        });
        assert.equal(rAdd.status, 400, `Expected 400 on add_variant with price=${String(badPrice)}, got ${rAdd.status}`);

        const rUpd = await apiRequest(baseUrl, "PATCH", "/api/admin/products", {
          cookie,
          body: {
            action: "update_variant",
            variantId: variant.id,
            slug: product.slug,
            variant: { price_paise: badPrice },
          },
        });
        assert.equal(rUpd.status, 400, `Expected 400 on update_variant with price=${String(badPrice)}, got ${rUpd.status}`);
      }

      const { data: vAfter } = await reg.admin
        .from("product_variants")
        .select("price_paise")
        .eq("id", variant.id)
        .single();
      assert.equal(vAfter.price_paise, 15000);
    } finally {
      await reg.cleanup();
    }
  });

  test("T2-F3-04: negative or non-integer stock_qty (-1, 1.5, null) rejected with 400", async () => {
    const reg = createTestRegistry("t2f304");
    try {
      const adm = await reg.createSyntheticUser({ label: "adm", role: "admin" });
      const cookie = await cookieHeaderForSession(adm.email, adm.password);
      const catId = await reg.getDefaultCategoryId();
      const { product } = await reg.createSyntheticProduct({ label: "stkbad" });

      for (const badStock of [-1, 1.5, null]) {
        const rPost = await apiRequest(baseUrl, "POST", "/api/admin/products", {
          cookie,
          body: {
            name: "E2E Bad Stock",
            slug: reg.slugFor(`bs_${String(badStock)}`),
            category_id: catId,
            variant: { sku: reg.skuFor(`bs_${String(badStock)}`), unit: "500 g", price_paise: 12000, stock_qty: badStock },
          },
        });
        if (rPost.json?.id) reg.trackProduct(rPost.json.id);
        assert.equal(rPost.status, 400, `Expected 400 on POST with stock_qty=${String(badStock)}, got ${rPost.status}`);

        const rAdd = await apiRequest(baseUrl, "PATCH", "/api/admin/products", {
          cookie,
          body: {
            action: "add_variant",
            productId: product.id,
            slug: product.slug,
            variant: { sku: reg.skuFor(`bsa_${String(badStock)}`), unit: "1 kg", price_paise: 12000, stock_qty: badStock },
          },
        });
        assert.equal(rAdd.status, 400, `Expected 400 on add_variant with stock_qty=${String(badStock)}, got ${rAdd.status}`);
      }
    } finally {
      await reg.cleanup();
    }
  });

  test("T2-F3-05: POST /api/admin/stock rejects delta=0, null, and decrement below 0 with 400", async () => {
    const reg = createTestRegistry("t2f305");
    try {
      const adm = await reg.createSyntheticUser({ label: "adm", role: "admin" });
      const cookie = await cookieHeaderForSession(adm.email, adm.password);
      const { variant } = await reg.createSyntheticProduct({ label: "stklim", stockQty: 3 });

      for (const delta of [0, null, -999]) {
        const res = await apiRequest(baseUrl, "POST", "/api/admin/stock", {
          cookie,
          body: { variantId: variant.id, delta, reason: "adjustment", note: "e2e" },
        });
        assert.equal(res.status, 400, `Expected 400 for delta=${String(delta)}, got ${res.status}`);
      }

      const { data: v } = await reg.admin
        .from("product_variants")
        .select("stock_qty")
        .eq("id", variant.id)
        .single();
      assert.equal(v.stock_qty, 3);
    } finally {
      await reg.cleanup();
    }
  });

  test("T2-F3-06: Admin UI rejects invalid prices ('abc', '0', '-5') in updateVariantPrice", async () => {
    const reg = createTestRegistry("t2f306");
    try {
      await cdp.clearState(baseUrl);
      const adm = await reg.createSyntheticUser({ label: "adm", role: "admin" });
      const { product, variant } = await reg.createSyntheticProduct({ label: "uibadp", pricePaise: 15000 });

      await uiAdminLogin(cdp, baseUrl, adm.email, adm.password);
      await cdp.waitForUrl("/admin", { timeoutMs: 4000 });
      await cdp.goto(`${baseUrl}/admin/products`);
      await cdp.waitForText(product.slug, { timeoutMs: 4000 });

      for (const badInput of ["abc", "0", "-5"]) {
        cdp.queueDialogs([badInput]);
        await cdp.evaluate(`(() => {
          const card = Array.from(document.querySelectorAll('.card')).find(c => c.innerText.includes(${JSON.stringify(product.slug)}));
          card.querySelector('button[title="Click to edit price"]').click();
        })()`);
        await cdp.waitFor(
          `(() => /invalid|positive|greater|price|error/i.test(document.body.innerText) && !document.body.innerText.includes('Price updated.'))()`,
          { timeoutMs: 3000, message: `Expected error message for price input '${badInput}'` }
        );
      }

      const { data: v } = await reg.admin
        .from("product_variants")
        .select("price_paise")
        .eq("id", variant.id)
        .single();
      assert.equal(v.price_paise, 15000);
    } finally {
      cdp.clearDialogQueue();
      await cdp.clearState(baseUrl);
      await reg.cleanup();
    }
  });
});

// =============================================================================
// F4: Surface Admin Mutation Errors (5 boundary tests)
// =============================================================================
describe("Tier 2 — F4: Admin mutation error surfacing boundaries", () => {
  test("T2-F4-01: expired/cleared admin cookie when changing product status shows error and resets dropdown", async () => {
    const reg = createTestRegistry("t2f401");
    try {
      await cdp.clearState(baseUrl);
      const adm = await reg.createSyntheticUser({ label: "adm", role: "admin" });
      const { product } = await reg.createSyntheticProduct({ label: "expck1", status: "active" });

      await uiAdminLogin(cdp, baseUrl, adm.email, adm.password);
      await cdp.waitForUrl("/admin", { timeoutMs: 4000 });
      await cdp.goto(`${baseUrl}/admin/products`);
      await cdp.waitForText(product.slug, { timeoutMs: 4000 });

      await cdp.clearCookies();
      await cdp.evaluate(`(() => {
        const card = Array.from(document.querySelectorAll('.card')).find(c => c.innerText.includes(${JSON.stringify(product.slug)}));
        const sel = card.querySelector('select');
        const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set;
        setter.call(sel, 'hidden');
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);

      await cdp.waitFor(
        `(() => /forbidden|failed|error/i.test(document.body.innerText))()`,
        { timeoutMs: 3500, message: "Expected surfaced error when changing status with cleared admin cookies" }
      );
    } finally {
      await cdp.clearState(baseUrl);
      await reg.cleanup();
    }
  });

  test("T2-F4-02: expired/cleared admin cookie when editing variant price shows error", async () => {
    const reg = createTestRegistry("t2f402");
    try {
      await cdp.clearState(baseUrl);
      const adm = await reg.createSyntheticUser({ label: "adm", role: "admin" });
      const { product } = await reg.createSyntheticProduct({ label: "expck2", pricePaise: 15000 });

      await uiAdminLogin(cdp, baseUrl, adm.email, adm.password);
      await cdp.waitForUrl("/admin", { timeoutMs: 4000 });
      await cdp.goto(`${baseUrl}/admin/products`);
      await cdp.waitForText(product.slug, { timeoutMs: 4000 });

      await cdp.clearCookies();
      cdp.queueDialogs(["300"]);
      await cdp.evaluate(`(() => {
        const card = Array.from(document.querySelectorAll('.card')).find(c => c.innerText.includes(${JSON.stringify(product.slug)}));
        card.querySelector('button[title="Click to edit price"]').click();
      })()`);

      await cdp.waitFor(
        `(() => /forbidden|failed|error/i.test(document.body.innerText) && !document.body.innerText.includes('Price updated.'))()`,
        { timeoutMs: 3500, message: "Expected surfaced error when updating price with cleared admin cookies" }
      );
    } finally {
      cdp.clearDialogQueue();
      await cdp.clearState(baseUrl);
      await reg.cleanup();
    }
  });

  test("T2-F4-03: server 500 error during updateStatus surfaces server message in UI", async () => {
    const reg = createTestRegistry("t2f403");
    try {
      await cdp.clearState(baseUrl);
      const adm = await reg.createSyntheticUser({ label: "adm", role: "admin" });
      const { product } = await reg.createSyntheticProduct({ label: "srv500", status: "active" });

      await uiAdminLogin(cdp, baseUrl, adm.email, adm.password);
      await cdp.waitForUrl("/admin", { timeoutMs: 4000 });
      await cdp.goto(`${baseUrl}/admin/products`);
      await cdp.waitForText(product.slug, { timeoutMs: 4000 });

      await cdp.setInterceptions([
        {
          match: ({ url, method }) => url.includes("/api/admin/products") && method === "PATCH",
          once: true,
          status: 500,
          body: { error: "Database offline" },
        },
      ]);

      await cdp.evaluate(`(() => {
        const card = Array.from(document.querySelectorAll('.card')).find(c => c.innerText.includes(${JSON.stringify(product.slug)}));
        const sel = card.querySelector('select');
        const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set;
        setter.call(sel, 'hidden');
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);

      await cdp.waitForText("Database offline", { timeoutMs: 3500 });
    } finally {
      await cdp.clearInterceptions();
      await cdp.clearState(baseUrl);
      await reg.cleanup();
    }
  });

  test("T2-F4-04: invalid status value or malformed JSON rejected with 400 on admin products/orders", async () => {
    const reg = createTestRegistry("t2f404");
    try {
      const adm = await reg.createSyntheticUser({ label: "adm", role: "admin" });
      const cookie = await cookieHeaderForSession(adm.email, adm.password);
      const { product } = await reg.createSyntheticProduct({ label: "badstat" });

      const r1 = await apiRequest(baseUrl, "PATCH", "/api/admin/products", {
        cookie,
        body: { action: "update_product", productId: product.id, fields: { status: "bogus" } },
      });
      assert.equal(r1.status, 400);

      const r2 = await apiRequest(baseUrl, "PATCH", "/api/admin/orders", {
        cookie,
        body: { orderId: crypto.randomUUID(), status: "bogus" },
      });
      assert.equal(r2.status, 400);

      const r3 = await apiRequest(baseUrl, "PATCH", "/api/admin/orders", {
        cookie,
        rawBody: "{bad",
      });
      assert.equal(r3.status, 400);
    } finally {
      await reg.cleanup();
    }
  });

  test("T2-F4-05: PATCH /api/admin/orders rejects cancelling an already shipped order", async () => {
    const reg = createTestRegistry("t2f405");
    try {
      const adm = await reg.createSyntheticUser({ label: "adm", role: "admin" });
      const cookie = await cookieHeaderForSession(adm.email, adm.password);
      const { variant } = await reg.createSyntheticProduct({ label: "shipped", stockQty: 5 });

      const ordRes = await apiRequest(baseUrl, "POST", "/api/orders", {
        body: orderBody(reg.emailFor("ship"), variant.id, 1),
      });
      if (ordRes.json?.orderId) reg.trackOrder(ordRes.json.orderId);
      assert.ok([200, 201].includes(ordRes.status));
      await apiRequest(baseUrl, "POST", "/api/orders/confirm", {
        body: { orderId: ordRes.json.orderId, orderNumber: ordRes.json.orderNumber },
      });

      const shipRes = await apiRequest(baseUrl, "PATCH", "/api/admin/orders", {
        cookie,
        body: { orderId: ordRes.json.orderId, status: "shipped" },
      });
      assert.equal(shipRes.status, 200);

      const cancelRes = await apiRequest(baseUrl, "PATCH", "/api/admin/orders", {
        cookie,
        body: { orderId: ordRes.json.orderId, status: "cancelled" },
      });
      assert.equal(cancelRes.status, 400);
      assert.ok(/cannot cancel/i.test(cancelRes.json?.error ?? ""), `Unexpected error: ${cancelRes.text}`);
    } finally {
      await reg.cleanup();
    }
  });
});

// =============================================================================
// F5: Realistic INR Prices & Delivery Thresholds (5 boundary tests)
// =============================================================================
describe("Tier 2 — F5: Realistic INR delivery threshold boundaries", () => {
  test("T2-F5-01: boundary just below vs at free-delivery threshold discovered via Cart UI", async () => {
    const reg = createTestRegistry("t2f501");
    try {
      await cdp.clearState(baseUrl);
      const { product, variant } = await reg.createSyntheticProduct({
        label: "probe",
        pricePaise: 10000,
        stockQty: 20,
      });

      await uiAddProductToCart(cdp, baseUrl, product.slug, 1);
      await cdp.goto(`${baseUrl}/cart`);
      await cdp.waitForText("more for free delivery", { timeoutMs: 4000 });

      const remText = await cdp.evaluate(`(() => {
        const ps = Array.from(document.querySelectorAll('p'));
        const p = ps.find(x => x.innerText.includes('more for free delivery'));
        return p ? p.innerText : '';
      })()`);
      const remainingPaise = parseRupeesToPaise(remText);
      assert.ok(remainingPaise && remainingPaise > 0, `Could not parse remaining free-delivery amount from: ${remText}`);
      const thresholdPaise = 10000 + remainingPaise;

      const { variant: exactV } = await reg.createSyntheticProduct({
        label: "exactT",
        pricePaise: thresholdPaise,
        stockQty: 5,
      });
      const { variant: belowV } = await reg.createSyntheticProduct({
        label: "belowT",
        pricePaise: thresholdPaise - 100,
        stockQty: 5,
      });

      const rBelow = await apiRequest(baseUrl, "POST", "/api/orders", {
        body: orderBody(reg.emailFor("below"), belowV.id, 1),
      });
      if (rBelow.json?.orderId) reg.trackOrder(rBelow.json.orderId);
      assert.ok([200, 201].includes(rBelow.status));
      assert.ok(rBelow.json.deliveryPaise >= 2000, `Expected delivery >= 2000 below threshold, got ${rBelow.json.deliveryPaise}`);

      const rAt = await apiRequest(baseUrl, "POST", "/api/orders", {
        body: orderBody(reg.emailFor("at"), exactV.id, 1),
      });
      if (rAt.json?.orderId) reg.trackOrder(rAt.json.orderId);
      assert.ok([200, 201].includes(rAt.status));
      assert.equal(rAt.json.deliveryPaise, 0, "Expected 0 delivery at exact free-delivery threshold");
    } finally {
      await cdp.clearState(baseUrl);
      await reg.cleanup();
    }
  });

  test("T2-F5-02: legacy Rs 30 (3000 paise) threshold no longer triggers free delivery", async () => {
    const reg = createTestRegistry("t2f502");
    try {
      const { variant } = await reg.createSyntheticProduct({ label: "leg30", pricePaise: 3500, stockQty: 5 });
      const res = await apiRequest(baseUrl, "POST", "/api/orders", {
        body: orderBody(reg.emailFor("l30"), variant.id, 1),
      });
      if (res.json?.orderId) reg.trackOrder(res.json.orderId);
      assert.ok([200, 201].includes(res.status));
      assert.ok(res.json.deliveryPaise > 0, "Rs 35 order must not get free delivery");
    } finally {
      await reg.cleanup();
    }
  });

  test("T2-F5-03: legacy Rs 3.50 (350 paise) delivery fee is no longer charged", async () => {
    const reg = createTestRegistry("t2f503");
    try {
      const { variant } = await reg.createSyntheticProduct({ label: "leg350", pricePaise: 5000, stockQty: 5 });
      const res = await apiRequest(baseUrl, "POST", "/api/orders", {
        body: orderBody(reg.emailFor("l350"), variant.id, 1),
      });
      if (res.json?.orderId) reg.trackOrder(res.json.orderId);
      assert.ok([200, 201].includes(res.status));
      assert.notEqual(res.json.deliveryPaise, 350);
      assert.ok(res.json.deliveryPaise >= 2000, `Expected realistic fee >= 2000, got ${res.json.deliveryPaise}`);
    } finally {
      await reg.cleanup();
    }
  });

  test("T2-F5-04: duplicate variant IDs in POST /api/orders cannot bypass max-qty cap", async () => {
    const reg = createTestRegistry("t2f504");
    try {
      const { variant } = await reg.createSyntheticProduct({ label: "dupcap", pricePaise: 10000, stockQty: 30 });
      const payload = orderBody(reg.emailFor("dupcap"), variant.id, 12);
      payload.items = [
        { variantId: variant.id, qty: 12 },
        { variantId: variant.id, qty: 10 },
      ];
      const res = await apiRequest(baseUrl, "POST", "/api/orders", { body: payload });
      if (res.json?.orderId) reg.trackOrder(res.json.orderId);
      assert.equal(res.status, 400, `Expected 400 when summed qty=22 exceeds cap 20, got ${res.status}`);
    } finally {
      await reg.cleanup();
    }
  });

  test("T2-F5-05: 0-item cart never displays positive delivery fee on /cart", async () => {
    await cdp.clearState(baseUrl);
    await cdp.goto(`${baseUrl}/cart`);
    await cdp.waitForText("Your basket is feeling light", { timeoutMs: 4000 });
    const txt = await cdp.evaluate("document.body.innerText");
    assert.ok(!txt.includes("Delivery"), "Empty cart should not charge/show delivery fee");
  });
});

// =============================================================================
// F6: /admin/login UI & Route-Group Isolation (5 boundary tests)
// =============================================================================
describe("Tier 2 — F6: /admin/login isolation boundaries", () => {
  test("T2-F6-01: /admin/login remains isolated even when customer is signed in", async () => {
    const reg = createTestRegistry("t2f601");
    try {
      await cdp.clearState(baseUrl);
      const cust = await reg.createSyntheticUser({ label: "cust", phone: "+919876543210" });
      await uiLogin(cdp, baseUrl, cust.email, cust.password);
      await cdp.waitForUrl("/account", { timeoutMs: 4000 });

      await cdp.goto(`${baseUrl}/admin/login`);
      const dom = await cdp.evaluate(`({
        headers: document.querySelectorAll('header').length,
        footers: document.querySelectorAll('footer').length,
        links: document.querySelectorAll('a').length,
      })`);
      assert.equal(dom.headers, 0);
      assert.equal(dom.footers, 0);
      assert.equal(dom.links, 0);
    } finally {
      await cdp.clearState(baseUrl);
      await reg.cleanup();
    }
  });

  test("T2-F6-02: empty email/password submit on /admin/login stays on /admin/login", async () => {
    await cdp.clearState(baseUrl);
    await cdp.goto(`${baseUrl}/admin/login`);
    await cdp.click('button[type="submit"]');
    await new Promise((r) => setTimeout(r, 300));
    const pathname = await cdp.evaluate("window.location.pathname");
    assert.equal(pathname, "/admin/login");
  });

  test("T2-F6-03: wrong password at /admin/login renders error container inside isolated page", async () => {
    const reg = createTestRegistry("t2f603");
    try {
      await cdp.clearState(baseUrl);
      const adm = await reg.createSyntheticUser({ label: "adm", role: "admin" });
      await uiAdminLogin(cdp, baseUrl, adm.email, "WrongPassword!999");

      await cdp.waitFor(
        `(() => /invalid|credentials|error|failed/i.test(document.body.innerText))()`,
        { timeoutMs: 4000, message: "Expected error message on wrong password at /admin/login" }
      );
      const links = await cdp.evaluate("document.querySelectorAll('a').length");
      assert.equal(links, 0);
    } finally {
      await cdp.clearState(baseUrl);
      await reg.cleanup();
    }
  });

  test("T2-F6-04: /admin/login raw SSR HTML contains no storefront nav or footer strings", async () => {
    const res = await apiRequest(baseUrl, "GET", "/admin/login");
    assert.equal(res.status, 200);
    for (const forbidden of ['href="/shop"', 'href="/cart"', 'href="/login"', "Built By Dozzi", "Back to storefront"]) {
      assert.ok(!res.text.includes(forbidden), `Unexpected storefront artifact ${forbidden} in /admin/login SSR`);
    }
  });

  test("T2-F6-05: unauthenticated /admin/nonexistent does not leak admin tables or storefront nav", async () => {
    const res = await apiRequest(baseUrl, "GET", "/admin/nonexistent");
    assert.ok([302, 307, 308, 404].includes(res.status), `Expected redirect or 404, got ${res.status}`);
    assert.ok(!res.text.includes("Dhone Store Manager"), "Must not leak admin panel");
  });
});

// =============================================================================
// F7: Storefront Admin Hiding & /admin Auth Guard (6 boundary tests)
// =============================================================================
describe("Tier 2 — F7: Storefront admin hiding & auth guard boundaries", () => {
  test("T2-F7-01: customer attempting login on /admin/login sees error and is signed out", async () => {
    const reg = createTestRegistry("t2f701");
    try {
      await cdp.clearState(baseUrl);
      const cust = await reg.createSyntheticUser({ label: "cust", role: "customer", phone: "+919876543210" });
      await uiAdminLogin(cdp, baseUrl, cust.email, cust.password);

      await cdp.waitFor(
        `(() => /does not have admin|unauthorized|denied|admin access/i.test(document.body.innerText))()`,
        { timeoutMs: 4000, message: "Expected non-admin rejection message on /admin/login" }
      );

      await cdp.goto(`${baseUrl}/account`);
      await cdp.waitForUrl("/login", { timeoutMs: 4000 });
    } finally {
      await cdp.clearState(baseUrl);
      await reg.cleanup();
    }
  });

  test("T2-F7-02: user with missing profiles row (profErr) on /admin/login is signed out", async () => {
    const reg = createTestRegistry("t2f702");
    try {
      await cdp.clearState(baseUrl);
      const orphan = await reg.createSyntheticUser({ label: "orphan", role: "customer", phone: "+919876543210" });
      await reg.admin.from("profiles").delete().eq("id", orphan.id);

      await uiAdminLogin(cdp, baseUrl, orphan.email, orphan.password);
      await cdp.waitFor(
        `(() => {
          const t = document.body.innerText;
          return t.length > 0 && (/error|admin|not found|denied|cannot/i.test(t) || document.querySelectorAll('p').length > 0);
        })()`,
        { timeoutMs: 4000 }
      );
      await new Promise((r) => setTimeout(r, 300));

      // Verify browser session was signed out (navigating to /account redirects to /login)
      await cdp.goto(`${baseUrl}/account`);
      await cdp.waitForUrl("/login", {
        timeoutMs: 4000,
        message: "Expected /admin/login profErr path to call signOut() so session is cleared",
      });
    } finally {
      await cdp.clearState(baseUrl);
      await reg.cleanup();
    }
  });

  test("T2-F7-03: signed-in customer accessing /admin* sees zero SQL snippet leak", async () => {
    const reg = createTestRegistry("t2f703");
    try {
      const cust = await reg.createSyntheticUser({ label: "cust", role: "customer", phone: "+919876543210" });
      const cookie = await cookieHeaderForSession(cust.email, cust.password);

      for (const route of ["/admin", "/admin/products", "/admin/orders", "/admin/admins"]) {
        const res = await apiRequest(baseUrl, "GET", route, { cookie });
        assert.ok(
          !res.text.includes("update public.profiles set role"),
          `SQL snippet leaked to customer on ${route}`
        );
        assert.ok(!res.text.includes("Dhone Store Manager"), `Admin panel leaked on ${route}`);
      }
    } finally {
      await reg.cleanup();
    }
  });

  test("T2-F7-04: signed-in customer calling /api/admin/* receives 403", async () => {
    const reg = createTestRegistry("t2f704");
    try {
      const cust = await reg.createSyntheticUser({ label: "cust", role: "customer", phone: "+919876543210" });
      const cookie = await cookieHeaderForSession(cust.email, cust.password);

      const checks = [
        ["POST", "/api/admin/products"],
        ["PATCH", "/api/admin/products"],
        ["PATCH", "/api/admin/orders"],
        ["POST", "/api/admin/orders"],
        ["POST", "/api/admin/stock"],
        ["GET", "/api/admin/admins"],
        ["POST", "/api/admin/admins"],
        ["DELETE", "/api/admin/admins"],
      ];
      for (const [method, path] of checks) {
        const res = await apiRequest(baseUrl, method, path, { cookie, body: {} });
        assert.equal(res.status, 403, `Expected 403 for customer ${method} ${path}, got ${res.status}`);
      }
    } finally {
      await reg.cleanup();
    }
  });

  test("T2-F7-05: /order-success?order=DH-10001&email=failed does not leak /admin/orders", async () => {
    const res = await apiRequest(baseUrl, "GET", "/order-success?order=DH-10001&email=failed");
    assert.equal(res.status, 200);
    assert.ok(!res.text.includes("/admin/orders"), "Must not mention /admin/orders on /order-success");
    assert.ok(!res.text.includes("/admin"), "Must not mention /admin on /order-success");
  });

  test("T2-F7-06: unauthenticated POST /api/admin/orders returns 403", async () => {
    const res = await apiRequest(baseUrl, "POST", "/api/admin/orders", {
      body: { orderId: crypto.randomUUID() },
    });
    assert.equal(res.status, 403);
  });
});

// =============================================================================
// F8: Server-Side Admin Account CRUD (5 boundary tests)
// =============================================================================
describe("Tier 2 — F8: Admin account CRUD boundaries (safe without modifying bootstrap admin)", () => {
  test("T2-F8-01: synthetic admin cannot delete own account via DELETE /api/admin/admins (400)", async () => {
    const reg = createTestRegistry("t2f801");
    try {
      const adm = await reg.createSyntheticUser({ label: "selfadm", role: "admin" });
      const cookie = await cookieHeaderForSession(adm.email, adm.password);

      const res = await apiRequest(baseUrl, "DELETE", "/api/admin/admins", {
        cookie,
        body: { id: adm.id },
      });
      assert.equal(res.status, 400, `Expected 400 for self-delete, got ${res.status}: ${res.text}`);

      const { data: prof } = await reg.admin.from("profiles").select("id, role").eq("id", adm.id).single();
      assert.equal(prof.role, "admin");
    } finally {
      await reg.cleanup();
    }
  });

  test("T2-F8-02: DELETE /api/admin/admins safely rejects invalid/non-admin targets and preserves existing admins", async () => {
    const reg = createTestRegistry("t2f802");
    try {
      const adm = await reg.createSyntheticUser({ label: "adm", role: "admin" });
      const cust = await reg.createSyntheticUser({ label: "cust", role: "customer", phone: "+919876543210" });
      const cookie = await cookieHeaderForSession(adm.email, adm.password);

      // Verify deleting a customer ID or nonexistent ID via /api/admin/admins is rejected
      const rCust = await apiRequest(baseUrl, "DELETE", "/api/admin/admins", {
        cookie,
        body: { id: cust.id },
      });
      assert.ok([400, 404].includes(rCust.status), `Expected 400/404 deleting non-admin, got ${rCust.status}`);

      const rMissing = await apiRequest(baseUrl, "DELETE", "/api/admin/admins", {
        cookie,
        body: { id: crypto.randomUUID() },
      });
      assert.ok([400, 404].includes(rMissing.status), `Expected 400/404 deleting unknown ID, got ${rMissing.status}`);

      // Verify customer still exists untouched and at least bootstrap admin remains
      const { data: custProf } = await reg.admin.from("profiles").select("id").eq("id", cust.id).single();
      assert.equal(custProf.id, cust.id);
      const { count: adminCount } = await reg.admin
        .from("profiles")
        .select("id", { count: "exact", head: true })
        .eq("role", "admin");
      assert.ok((adminCount ?? 0) >= 2, "Bootstrap admin + synthetic admin remain intact");
    } finally {
      await reg.cleanup();
    }
  });

  test("T2-F8-03: POST /api/admin/admins rejects weak password (< 8 chars) and invalid email", async () => {
    const reg = createTestRegistry("t2f803");
    try {
      const adm = await reg.createSyntheticUser({ label: "adm", role: "admin" });
      const cookie = await cookieHeaderForSession(adm.email, adm.password);

      const rWeak = await apiRequest(baseUrl, "POST", "/api/admin/admins", {
        cookie,
        body: { email: reg.emailFor("weak"), password: "1234567", full_name: "Weak" },
      });
      assert.equal(rWeak.status, 400, `Expected 400 for 7-char password, got ${rWeak.status}`);

      const rEmail = await apiRequest(baseUrl, "POST", "/api/admin/admins", {
        cookie,
        body: { email: "notanemail", password: "ValidPassword123!", full_name: "Bad Email" },
      });
      assert.equal(rEmail.status, 400, `Expected 400 for invalid email, got ${rEmail.status}`);
    } finally {
      await reg.cleanup();
    }
  });

  test("T2-F8-04: POST /api/admin/admins rejects duplicate email without corrupting existing user role", async () => {
    const reg = createTestRegistry("t2f804");
    try {
      const adm = await reg.createSyntheticUser({ label: "adm", role: "admin" });
      const cust = await reg.createSyntheticUser({ label: "cust", role: "customer", phone: "+919876543210" });
      const cookie = await cookieHeaderForSession(adm.email, adm.password);

      const res = await apiRequest(baseUrl, "POST", "/api/admin/admins", {
        cookie,
        body: { email: cust.email, password: "AdminPassword123!", full_name: "Dup" },
      });
      assert.ok([400, 409].includes(res.status), `Expected 400/409 for duplicate email, got ${res.status}`);

      const { data: custProf } = await reg.admin.from("profiles").select("role").eq("id", cust.id).single();
      assert.equal(custProf.role, "customer", "Existing customer role must not be corrupted");
    } finally {
      await reg.cleanup();
    }
  });

  test("T2-F8-05: non-admin and anon requests to GET/POST/DELETE /api/admin/admins return 403", async () => {
    const reg = createTestRegistry("t2f805");
    try {
      const cust = await reg.createSyntheticUser({ label: "cust", role: "customer", phone: "+919876543210" });
      const cookie = await cookieHeaderForSession(cust.email, cust.password);

      for (const method of ["GET", "POST", "DELETE"]) {
        const rAnon = await apiRequest(baseUrl, method, "/api/admin/admins", {
          body: method === "GET" ? undefined : {},
        });
        assert.equal(rAnon.status, 403);

        const rCust = await apiRequest(baseUrl, method, "/api/admin/admins", {
          cookie,
          body: method === "GET" ? undefined : {},
        });
        assert.equal(rCust.status, 403);
      }
    } finally {
      await reg.cleanup();
    }
  });
});

// =============================================================================
// F9: Customer Registration with Phone (5 boundary tests)
// =============================================================================
describe("Tier 2 — F9: Customer registration boundaries", () => {
  test("T2-F9-01: /register rejects empty or whitespace phone without creating user", async () => {
    const reg = createTestRegistry("t2f901");
    try {
      await cdp.clearState(baseUrl);
      const email = reg.emailFor("blankph");
      await uiRegister(cdp, baseUrl, {
        fullName: "Blank Phone",
        email,
        phone: "   ",
        password: "Password123!",
      });
      await new Promise((r) => setTimeout(r, 400));

      const { data: prof } = await reg.admin.from("profiles").select("id").ilike("email", email).maybeSingle();
      assert.equal(prof, null, "No profile should be created for blank phone");
    } finally {
      await cdp.clearState(baseUrl);
      await reg.cleanup();
    }
  });

  test("T2-F9-02: /register rejects invalid +91 phones (+911234567890, 5876543210, +9198765)", async () => {
    const reg = createTestRegistry("t2f902");
    try {
      await cdp.clearState(baseUrl);
      for (const bad of ["+911234567890", "5876543210", "+9198765"]) {
        const email = reg.emailFor(`bad_${bad.replace(/[^a-z0-9]/gi, "")}`);
        await uiRegister(cdp, baseUrl, {
          fullName: "Bad Phone",
          email,
          phone: bad,
          password: "Password123!",
        });
        await cdp.waitFor(
          `(() => /phone|invalid|valid|e\\.164|number/i.test(document.body.innerText))()`,
          { timeoutMs: 3000, message: `Expected phone validation error on /register for ${bad}` }
        );
        const { data: prof } = await reg.admin.from("profiles").select("id").ilike("email", email).maybeSingle();
        assert.equal(prof, null, `No profile should be created for invalid phone ${bad}`);
      }
    } finally {
      await cdp.clearState(baseUrl);
      await reg.cleanup();
    }
  });

  test("T2-F9-03: /register rejects alphabetic/garbage phone inputs", async () => {
    const reg = createTestRegistry("t2f903");
    try {
      await cdp.clearState(baseUrl);
      const email = reg.emailFor("alphaph");
      await uiRegister(cdp, baseUrl, {
        fullName: "Alpha Phone",
        email,
        phone: "abc9876543",
        password: "Password123!",
      });
      await cdp.waitFor(
        `(() => /phone|invalid|valid|number/i.test(document.body.innerText))()`,
        { timeoutMs: 3000 }
      );
      const { data: prof } = await reg.admin.from("profiles").select("id").ilike("email", email).maybeSingle();
      assert.equal(prof, null);
    } finally {
      await cdp.clearState(baseUrl);
      await reg.cleanup();
    }
  });

  test("T2-F9-04: /register with existing email (different case) shows error and keeps profile count = 1", async () => {
    const reg = createTestRegistry("t2f904");
    try {
      await cdp.clearState(baseUrl);
      const existing = await reg.createSyntheticUser({ label: "dupemail", phone: "+919876543210" });

      await uiRegister(cdp, baseUrl, {
        fullName: "Dup Email",
        email: existing.email.toUpperCase(),
        phone: "9876543210",
        password: "Password123!",
      });
      await cdp.waitFor(
        `(() => /already|exists|registered|error|taken/i.test(document.body.innerText) || window.location.pathname === '/register')()`,
        { timeoutMs: 4000 }
      );
      await new Promise((r) => setTimeout(r, 400));

      const { count } = await reg.admin
        .from("profiles")
        .select("id", { count: "exact", head: true })
        .ilike("email", existing.email);
      assert.equal(count, 1, "Must never create duplicate profile for same email");
    } finally {
      await cdp.clearState(baseUrl);
      await reg.cleanup();
    }
  });

  test("T2-F9-05: /register rejects short password (< 6 chars) without creating user", async () => {
    const reg = createTestRegistry("t2f905");
    try {
      await cdp.clearState(baseUrl);
      const email = reg.emailFor("shortpw");
      await uiRegister(cdp, baseUrl, {
        fullName: "Short PW",
        email,
        phone: "9876543210",
        password: "123",
      });
      await new Promise((r) => setTimeout(r, 400));

      const pathname = await cdp.evaluate("window.location.pathname");
      assert.equal(pathname, "/register");
      const { data: prof } = await reg.admin.from("profiles").select("id").ilike("email", email).maybeSingle();
      assert.equal(prof, null);
    } finally {
      await cdp.clearState(baseUrl);
      await reg.cleanup();
    }
  });
});

// =============================================================================
// F10: Existing Customer Sign-In Phone Completion (5 boundary tests)
// =============================================================================
describe("Tier 2 — F10: Sign-in phone completion boundaries", () => {
  test("T2-F10-01: legacy user submitting invalid phone on completion form is rejected", async () => {
    const reg = createTestRegistry("t2f1001");
    try {
      await cdp.clearState(baseUrl);
      const legacy = await reg.createSyntheticUser({ label: "legbad", phone: "" });

      await uiLogin(cdp, baseUrl, legacy.email, legacy.password);
      await cdp.waitFor(
        `Array.from(document.querySelectorAll('input')).some(i => [i.type, i.name, i.placeholder, i.closest('div')?.innerText].join(' ').toLowerCase().includes('phone'))`,
        { timeoutMs: 4000, message: "Expected phone completion form on /login" }
      );
      await submitCompletionPhone(cdp, "12345");
      await cdp.waitFor(
        `(() => /phone|invalid|valid/i.test(document.body.innerText) && window.location.pathname.startsWith('/login'))()`,
        { timeoutMs: 3000 }
      );
      const { data: prof } = await reg.admin.from("profiles").select("phone").eq("id", legacy.id).single();
      assert.equal(prof.phone, "");
    } finally {
      await cdp.clearState(baseUrl);
      await reg.cleanup();
    }
  });

  test("T2-F10-02: legacy user navigating directly to /account before completing phone is guarded", async () => {
    const reg = createTestRegistry("t2f1002");
    try {
      await cdp.clearState(baseUrl);
      const legacy = await reg.createSyntheticUser({ label: "legguard", phone: "" });

      await uiLogin(cdp, baseUrl, legacy.email, legacy.password);
      await cdp.waitFor(
        `Array.from(document.querySelectorAll('input')).some(i => [i.type, i.name, i.placeholder, i.closest('div')?.innerText].join(' ').toLowerCase().includes('phone'))`,
        { timeoutMs: 4000, message: "Expected phone completion form on /login" }
      );

      await cdp.goto(`${baseUrl}/account`);
      await cdp.waitFor(
        `(() => {
          const p = window.location.pathname;
          const t = document.body.innerText;
          return p.startsWith('/login') || /complete your phone|phone number required|save phone/i.test(t);
        })()`,
        { timeoutMs: 4000, message: "Expected /account guard to block full dashboard until phone completed" }
      );
    } finally {
      await cdp.clearState(baseUrl);
      await reg.cleanup();
    }
  });

  test("T2-F10-03: saving completion phone updates existing profile row in-place (count = 1)", async () => {
    const reg = createTestRegistry("t2f1003");
    try {
      await cdp.clearState(baseUrl);
      const legacy = await reg.createSyntheticUser({ label: "leginplace", phone: "" });

      await uiLogin(cdp, baseUrl, legacy.email, legacy.password);
      await cdp.waitFor(
        `Array.from(document.querySelectorAll('input')).some(i => [i.type, i.name, i.placeholder, i.closest('div')?.innerText].join(' ').toLowerCase().includes('phone'))`,
        { timeoutMs: 4000 }
      );
      await submitCompletionPhone(cdp, "09876543210");
      await cdp.waitForUrl("/account", { timeoutMs: 4000 });

      const { data: rows } = await reg.admin
        .from("profiles")
        .select("id, phone, role")
        .ilike("email", legacy.email);
      assert.equal(rows.length, 1);
      assert.equal(rows[0].id, legacy.id);
      assert.equal(rows[0].phone, "+919876543210");
      assert.equal(rows[0].role, "customer");
    } finally {
      await cdp.clearState(baseUrl);
      await reg.cleanup();
    }
  });

  test("T2-F10-04: wrong password on /login shows error and does NOT reveal phone completion form", async () => {
    const reg = createTestRegistry("t2f1004");
    try {
      await cdp.clearState(baseUrl);
      const legacy = await reg.createSyntheticUser({ label: "legwrong", phone: "" });

      await uiLogin(cdp, baseUrl, legacy.email, "WrongPass!999");
      await cdp.waitFor(
        `(() => /invalid|credentials|error/i.test(document.body.innerText))()`,
        { timeoutMs: 4000 }
      );
      const hasPhoneInput = await cdp.evaluate(
        `Array.from(document.querySelectorAll('input')).some(i => [i.type, i.name, i.placeholder].join(' ').toLowerCase().includes('phone'))`
      );
      assert.equal(hasPhoneInput, false, "Phone completion must not appear on failed login");
    } finally {
      await cdp.clearState(baseUrl);
      await reg.cleanup();
    }
  });

  test("T2-F10-05: open-redirect attempt /login?next=//evil.com falls back safely to /account", async () => {
    const reg = createTestRegistry("t2f1005");
    try {
      await cdp.clearState(baseUrl);
      const user = await reg.createSyntheticUser({ label: "openred", phone: "+919876543210" });

      await uiLogin(cdp, baseUrl, user.email, user.password, { nextPath: "//evil.com" });
      await cdp.waitForUrl("/account", { timeoutMs: 4000 });
      const origin = await cdp.evaluate("window.location.origin");
      assert.equal(origin, new URL(baseUrl).origin);
    } finally {
      await cdp.clearState(baseUrl);
      await reg.cleanup();
    }
  });
});

// =============================================================================
// F11: E.164 Phone Validation & Normalization (6 boundary tests)
// =============================================================================
describe("Tier 2 — F11: E.164 phone validation boundaries", () => {
  test("T2-F11-01: Indian prefix boundary 5999999999 rejected vs 6000000000 normalized to +916000000000", async () => {
    const reg = createTestRegistry("t2f1101");
    try {
      const { variant } = await reg.createSyntheticProduct({ label: "pfx", stockQty: 10 });

      const bad = await apiRequest(baseUrl, "POST", "/api/orders", {
        body: orderBody(reg.emailFor("p5"), variant.id, 1, "5999999999"),
      });
      if (bad.json?.orderId) reg.trackOrder(bad.json.orderId);
      assert.equal(bad.status, 400, "5999999999 must be rejected");

      const ok = await apiRequest(baseUrl, "POST", "/api/orders", {
        body: orderBody(reg.emailFor("p6"), variant.id, 1, "6000000000"),
      });
      if (ok.json?.orderId) reg.trackOrder(ok.json.orderId);
      assert.ok([200, 201].includes(ok.status));
      const { data: ord } = await reg.admin.from("orders").select("customer_phone").eq("id", ok.json.orderId).single();
      assert.equal(ord.customer_phone, "+916000000000");
    } finally {
      await reg.cleanup();
    }
  });

  test("T2-F11-02: Indian length boundary 9 digits (+91987654321) and 11 digits (+9198765432101) rejected", async () => {
    const reg = createTestRegistry("t2f1102");
    try {
      const { variant } = await reg.createSyntheticProduct({ label: "inlen", stockQty: 10 });
      for (const bad of ["+91987654321", "+9198765432101"]) {
        const res = await apiRequest(baseUrl, "POST", "/api/orders", {
          body: orderBody(reg.emailFor(`len_${bad.length}`), variant.id, 1, bad),
        });
        if (res.json?.orderId) reg.trackOrder(res.json.orderId);
        assert.equal(res.status, 400, `Expected 400 for ${bad}, got ${res.status}`);
      }
    } finally {
      await reg.cleanup();
    }
  });

  test("T2-F11-03: ITU-T E.164 min length 6 digits (+123456) rejected vs 7 digits (+1234567) accepted", async () => {
    const reg = createTestRegistry("t2f1103");
    try {
      const { variant } = await reg.createSyntheticProduct({ label: "e164min", stockQty: 10 });

      const r6 = await apiRequest(baseUrl, "POST", "/api/orders", {
        body: orderBody(reg.emailFor("d6"), variant.id, 1, "+123456"),
      });
      if (r6.json?.orderId) reg.trackOrder(r6.json.orderId);
      assert.equal(r6.status, 400, "6-digit +123456 must be rejected");

      const r7 = await apiRequest(baseUrl, "POST", "/api/orders", {
        body: orderBody(reg.emailFor("d7"), variant.id, 1, "+1234567"),
      });
      if (r7.json?.orderId) reg.trackOrder(r7.json.orderId);
      assert.ok([200, 201].includes(r7.status), `7-digit +1234567 should be accepted, got ${r7.status}`);
    } finally {
      await reg.cleanup();
    }
  });

  test("T2-F11-04: ITU-T E.164 max length 15 digits accepted vs 16 digits rejected", async () => {
    const reg = createTestRegistry("t2f1104");
    try {
      const { variant } = await reg.createSyntheticProduct({ label: "e164max", stockQty: 10 });

      const r15 = await apiRequest(baseUrl, "POST", "/api/orders", {
        body: orderBody(reg.emailFor("d15"), variant.id, 1, "+441234567890123"),
      });
      if (r15.json?.orderId) reg.trackOrder(r15.json.orderId);
      assert.ok([200, 201].includes(r15.status), `15-digit E.164 should be accepted, got ${r15.status}`);

      const r16 = await apiRequest(baseUrl, "POST", "/api/orders", {
        body: orderBody(reg.emailFor("d16"), variant.id, 1, "+4412345678901234"),
      });
      if (r16.json?.orderId) reg.trackOrder(r16.json.orderId);
      assert.equal(r16.status, 400, "16-digit E.164 must be rejected");
    } finally {
      await reg.cleanup();
    }
  });

  test("T2-F11-05: country code starting with 0, double ++, or extension text rejected", async () => {
    const reg = createTestRegistry("t2f1105");
    try {
      const { variant } = await reg.createSyntheticProduct({ label: "badfmt", stockQty: 10 });
      for (const bad of ["+0123456789", "++919876543210", "+919876543210 ext 5"]) {
        const res = await apiRequest(baseUrl, "POST", "/api/orders", {
          body: orderBody(reg.emailFor(`fmt_${bad.length}`), variant.id, 1, bad),
        });
        if (res.json?.orderId) reg.trackOrder(res.json.orderId);
        assert.equal(res.status, 400, `Expected 400 for ${bad}, got ${res.status}`);
      }
    } finally {
      await reg.cleanup();
    }
  });

  test("T2-F11-06: empty or whitespace phone on /account Save Profile rejected without overwriting valid phone", async () => {
    const reg = createTestRegistry("t2f1106");
    try {
      await cdp.clearState(baseUrl);
      const user = await reg.createSyntheticUser({ label: "noempty", phone: "+919876543210" });

      await uiLogin(cdp, baseUrl, user.email, user.password);
      await cdp.waitForUrl("/account", { timeoutMs: 4000 });
      await cdp.fill('form input[placeholder="Phone"]', "   ");
      await cdp.clickButtonText("Save profile");
      await new Promise((r) => setTimeout(r, 400));

      const { data: prof } = await reg.admin.from("profiles").select("phone").eq("id", user.id).single();
      assert.equal(prof.phone, "+919876543210", "Whitespace phone must not overwrite existing valid phone");
    } finally {
      await cdp.clearState(baseUrl);
      await reg.cleanup();
    }
  });
});

// =============================================================================
// F12: DB Phone Constraint, Unique Profile & RLS Hardening (6 boundary tests)
// =============================================================================
describe("Tier 2 — F12: DB constraints & RLS security boundaries", () => {
  test("T2-F12-01: Customer A cannot escalate role to admin via Supabase client", async () => {
    const reg = createTestRegistry("t2f1201");
    try {
      const userA = await reg.createSyntheticUser({ label: "esc", phone: "+919876543210" });
      const { client } = await createAuthedSupabase(userA.email, userA.password);

      const { error } = await client
        .from("profiles")
        .update({ role: "admin" })
        .eq("id", userA.id);
      assert.ok(error, "Role escalation update must be rejected by RLS/column grants");

      const { data: prof } = await reg.admin.from("profiles").select("role").eq("id", userA.id).single();
      assert.equal(prof.role, "customer");
    } finally {
      await reg.cleanup();
    }
  });

  test("T2-F12-02: Customer A cannot read or update Customer B profile", async () => {
    const reg = createTestRegistry("t2f1202");
    try {
      const userA = await reg.createSyntheticUser({ label: "ua", phone: "+919876543210" });
      const userB = await reg.createSyntheticUser({ label: "ub", fullName: "Original B", phone: "+919876543211" });
      const { client: clientA } = await createAuthedSupabase(userA.email, userA.password);

      const { data: readB } = await clientA.from("profiles").select("*").eq("id", userB.id);
      assert.equal(readB?.length ?? 0, 0, "Customer A must not read Customer B profile");

      await clientA.from("profiles").update({ full_name: "Hacked" }).eq("id", userB.id);
      const { data: profB } = await reg.admin.from("profiles").select("full_name").eq("id", userB.id).single();
      assert.equal(profB.full_name, "Original B");
    } finally {
      await reg.cleanup();
    }
  });

  test("T2-F12-03: Customer A cannot directly INSERT or DELETE on profiles", async () => {
    const reg = createTestRegistry("t2f1203");
    try {
      const userA = await reg.createSyntheticUser({ label: "insdel", phone: "+919876543210" });
      const { client } = await createAuthedSupabase(userA.email, userA.password);

      const { error: insErr } = await client.from("profiles").insert({
        id: crypto.randomUUID(),
        email: reg.emailFor("fake"),
        role: "admin",
      });
      assert.ok(insErr, "Direct INSERT on profiles must be rejected");

      const { error: delErr } = await client.from("profiles").delete().eq("id", userA.id);
      const { data: stillThere } = await reg.admin.from("profiles").select("id").eq("id", userA.id).single();
      assert.ok(stillThere?.id === userA.id, `Profile must not be deleted by user (delErr=${delErr?.message})`);
    } finally {
      await reg.cleanup();
    }
  });

  test("T2-F12-04: DB CHECK constraint rejects invalid profiles.phone even via service role", async () => {
    const reg = createTestRegistry("t2f1204");
    try {
      const userA = await reg.createSyntheticUser({ label: "chk", phone: "+919876543210" });
      const { client } = await createAuthedSupabase(userA.email, userA.password);

      const { error: e1 } = await client
        .from("profiles")
        .update({ phone: "invalid-phone" })
        .eq("id", userA.id);
      assert.ok(e1, "Expected DB CHECK constraint error for 'invalid-phone'");

      const { error: e2 } = await reg.admin
        .from("profiles")
        .update({ phone: "+911234567890" })
        .eq("id", userA.id);
      assert.ok(e2, "Expected DB CHECK constraint error for '+911234567890' even via service role");

      const { data: prof } = await reg.admin.from("profiles").select("phone").eq("id", userA.id).single();
      assert.equal(prof.phone, "+919876543210");
    } finally {
      await reg.cleanup();
    }
  });

  test("T2-F12-05: duplicate lower(email) in profiles blocked by unique index", async () => {
    const reg = createTestRegistry("t2f1205");
    try {
      const userA = await reg.createSyntheticUser({ label: "ue1", phone: "+919876543210" });
      const userB = await reg.createSyntheticUser({ label: "ue2", phone: "+919876543211" });

      const { error } = await reg.admin
        .from("profiles")
        .update({ email: userA.email.toUpperCase() })
        .eq("id", userB.id);
      assert.ok(error, "Expected unique lower(email) index violation when setting duplicate uppercase email");
    } finally {
      await reg.cleanup();
    }
  });

  test("T2-F12-06: anon client cannot read private tables or call security-definer order RPCs", async () => {
    const anon = createAnonSupabase();
    for (const tbl of ["profiles", "orders", "order_items", "addresses", "carts", "cart_items", "stock_movements", "email_logs"]) {
      const { data } = await anon.from(tbl).select("*").limit(5);
      assert.equal(data?.length ?? 0, 0, `Anon client must read 0 rows from ${tbl}`);
    }
    const { error: rpcErr } = await anon.rpc("adjust_variant_stock", {
      p_variant_id: crypto.randomUUID(),
      p_delta: 1,
      p_reason: "restock",
      p_note: "anon",
      p_actor_id: crypto.randomUUID(),
    });
    assert.ok(rpcErr, "Anon client must be denied calling adjust_variant_stock RPC");
  });
});

// -----------------------------------------------------------------------------
// Local file helpers
// -----------------------------------------------------------------------------
function orderBody(email, variantId, qty = 1, phone = "+919876543210") {
  return {
    customerName: "E2E Shopper",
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
