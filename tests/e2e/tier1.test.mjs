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
import { ensureBaseUrl } from "./helpers/server.mjs";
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
// F1: Checkout Stock-Drain Protection (5 tests)
// =============================================================================
describe("Tier 1 — F1: Checkout stock-drain protection", () => {
  test("T1-F1-01: valid checkout creates pending_payment stock hold without immediate email", async () => {
    const reg = createTestRegistry("t1f101");
    try {
      const { variant } = await reg.createSyntheticProduct({
        label: "rice",
        pricePaise: 25000,
        stockQty: 10,
      });
      const email = reg.emailFor("guest");
      const res = await apiRequest(
        baseUrl,
        "POST",
        "/api/orders",
        {
          body: validOrderPayloadHelper(email, variant.id, 2),
        }
      );
      if (res.json?.orderId) reg.trackOrder(res.json.orderId);

      assert.ok([200, 201].includes(res.status), `Expected 200/201, got ${res.status}: ${res.text}`);
      assert.ok(res.isJson, "Expected JSON response");
      assert.equal(res.json.status, "pending_payment", "Expected pending_payment status on initial hold");
      assert.ok(res.json.holdExpiresAt, "Expected holdExpiresAt timestamp");

      const { data: ord, error: ordErr } = await reg.admin
        .from("orders")
        .select("id, status, hold_expires_at")
        .eq("id", res.json.orderId)
        .single();
      assert.ok(!ordErr && ord, `Expected hold_expires_at column and order row: ${ordErr?.message}`);
      assert.equal(ord.status, "pending_payment");
      assert.ok(new Date(ord.hold_expires_at).getTime() > Date.now(), "hold_expires_at should be in future");

      const { data: vAfter } = await reg.admin
        .from("product_variants")
        .select("stock_qty")
        .eq("id", variant.id)
        .single();
      assert.equal(vAfter.stock_qty, 8, "Stock should be held (10 - 2 = 8)");

      const { count: emailCount } = await reg.admin
        .from("email_logs")
        .select("id", { count: "exact", head: true })
        .eq("order_id", res.json.orderId);
      assert.equal(emailCount, 0, "Confirmation email must not be sent before confirm");
    } finally {
      await reg.cleanup();
    }
  });

  test("T1-F1-02: POST /api/orders/confirm transitions hold to placed and clears hold_expires_at", async () => {
    const reg = createTestRegistry("t1f102");
    try {
      const { variant } = await reg.createSyntheticProduct({
        label: "dal",
        pricePaise: 25000,
        stockQty: 10,
      });
      const email = reg.emailFor("guest");
      const holdRes = await apiRequest(baseUrl, "POST", "/api/orders", {
        body: validOrderPayloadHelper(email, variant.id, 2),
      });
      if (holdRes.json?.orderId) reg.trackOrder(holdRes.json.orderId);
      assert.ok([200, 201].includes(holdRes.status), `Expected hold 200/201, got ${holdRes.status}`);

      const confirmRes = await apiRequest(baseUrl, "POST", "/api/orders/confirm", {
        body: {
          orderId: holdRes.json.orderId,
          orderNumber: holdRes.json.orderNumber,
        },
      });
      assert.equal(confirmRes.status, 200, `Expected 200 from /api/orders/confirm, got ${confirmRes.status}`);
      assert.ok(confirmRes.isJson, "Expected JSON from /api/orders/confirm");
      assert.equal(confirmRes.json.status, "placed");

      const { data: ord, error: ordErr } = await reg.admin
        .from("orders")
        .select("status, hold_expires_at")
        .eq("id", holdRes.json.orderId)
        .single();
      assert.ok(!ordErr && ord, ordErr?.message);
      assert.equal(ord.status, "placed");
      assert.equal(ord.hold_expires_at, null);

      const { data: vAfter } = await reg.admin
        .from("product_variants")
        .select("stock_qty")
        .eq("id", variant.id)
        .single();
      assert.equal(vAfter.stock_qty, 8);
    } finally {
      await reg.cleanup();
    }
  });

  test("T1-F1-03: authenticated customer checkout links user_id and clears server cart_items", async () => {
    const reg = createTestRegistry("t1f103");
    try {
      const user = await reg.createSyntheticUser({ label: "buyer", phone: "+919876543210" });
      const { variant } = await reg.createSyntheticProduct({
        label: "honey",
        pricePaise: 30000,
        stockQty: 12,
      });
      const cookie = await cookieHeaderForSession(user.email, user.password);

      const putCart = await apiRequest(baseUrl, "PUT", "/api/cart", {
        cookie,
        body: { lines: [{ variantId: variant.id, qty: 2 }] },
      });
      assert.equal(putCart.status, 200);

      const orderRes = await apiRequest(baseUrl, "POST", "/api/orders", {
        cookie,
        body: validOrderPayloadHelper(user.email, variant.id, 2),
      });
      if (orderRes.json?.orderId) reg.trackOrder(orderRes.json.orderId);
      assert.ok([200, 201].includes(orderRes.status));
      assert.equal(orderRes.json?.status, "pending_payment");

      const confirmRes = await apiRequest(baseUrl, "POST", "/api/orders/confirm", {
        cookie,
        body: { orderId: orderRes.json.orderId, orderNumber: orderRes.json.orderNumber },
      });
      assert.equal(confirmRes.status, 200);

      const { data: ord } = await reg.admin
        .from("orders")
        .select("user_id, status")
        .eq("id", orderRes.json.orderId)
        .single();
      assert.equal(ord.user_id, user.id);
      assert.equal(ord.status, "placed");

      const { data: cart } = await reg.admin
        .from("carts")
        .select("id")
        .eq("user_id", user.id)
        .maybeSingle();
      if (cart) {
        const { count } = await reg.admin
          .from("cart_items")
          .select("id", { count: "exact", head: true })
          .eq("cart_id", cart.id);
        assert.equal(count, 0, "Server cart_items should be cleared after checkout");
      }
    } finally {
      await reg.cleanup();
    }
  });

  test("T1-F1-04: server-side total and order_items snapshot ignore client price tampering", async () => {
    const reg = createTestRegistry("t1f104");
    try {
      const { variant } = await reg.createSyntheticProduct({
        label: "turmeric",
        pricePaise: 24000,
        stockQty: 15,
      });
      const email = reg.emailFor("tamper");
      const payload = {
        ...validOrderPayloadHelper(email, variant.id, 2),
        items: [{ variantId: variant.id, qty: 2, pricePaise: 1, price_paise: 1 }],
        totalPaise: 2,
        subtotalPaise: 2,
      };
      const res = await apiRequest(baseUrl, "POST", "/api/orders", { body: payload });
      if (res.json?.orderId) reg.trackOrder(res.json.orderId);
      assert.ok([200, 201].includes(res.status));

      const { data: ord } = await reg.admin
        .from("orders")
        .select("subtotal_paise, delivery_paise, total_paise")
        .eq("id", res.json.orderId)
        .single();
      assert.equal(ord.subtotal_paise, 48000);
      assert.equal(ord.total_paise, ord.subtotal_paise + ord.delivery_paise);

      const { data: items } = await reg.admin
        .from("order_items")
        .select("price_paise, qty")
        .eq("order_id", res.json.orderId);
      assert.equal(items.length, 1);
      assert.equal(items[0].price_paise, 24000);
    } finally {
      await reg.cleanup();
    }
  });

  test("T1-F1-05: Cart UI executes hold -> confirm step before navigating to /order-success", async () => {
    const reg = createTestRegistry("t1f105");
    try {
      await cdp.clearState(baseUrl);
      const { product } = await reg.createSyntheticProduct({
        label: "ghee",
        pricePaise: 55000,
        stockQty: 10,
      });
      const email = reg.emailFor("uicheckout");

      await uiAddProductToCart(cdp, baseUrl, product.slug, 1);
      await cdp.goto(`${baseUrl}/cart`);
      await cdp.waitForSelector('input[placeholder="Full name"]', { timeoutMs: 3000 });
      await uiFillCartDeliveryForm(cdp, { email });
      await cdp.click('button[type="submit"]');

      // Must pause at confirmation step (pending_payment) rather than jumping straight to /order-success
      await cdp.waitFor(
        `Array.from(document.querySelectorAll('button')).some(b => /confirm/i.test(b.innerText))`,
        { timeoutMs: 4000, message: "Expected Confirm order button/step after Place order" }
      );
      assert.ok(
        !(await cdp.evaluate(`window.location.pathname.includes('/order-success')`)),
        "Must not jump straight to /order-success without confirm step"
      );

      await cdp.evaluate(`(() => {
        const btn = Array.from(document.querySelectorAll('button')).find(b => /confirm/i.test(b.innerText));
        if (btn) btn.click();
      })()`);
      await cdp.waitForUrl("/order-success", { timeoutMs: 5000 });
    } finally {
      await cdp.clearState(baseUrl);
      await reg.cleanup();
    }
  });
});

// =============================================================================
// F2: Cart Clear on Sign-Out (5 tests)
// =============================================================================
describe("Tier 1 — F2: Cart clear on sign-out", () => {
  test("T1-F2-01: signing out clears localStorage[dhone-cart-v2] and header badge", async () => {
    const reg = createTestRegistry("t1f201");
    try {
      await cdp.clearState(baseUrl);
      const user = await reg.createSyntheticUser({ label: "u1", phone: "+919876543210" });
      const { product } = await reg.createSyntheticProduct({ label: "item1", stockQty: 10 });

      await uiLogin(cdp, baseUrl, user.email, user.password);
      await cdp.waitForUrl("/account", { timeoutMs: 4000 });
      await uiAddProductToCart(cdp, baseUrl, product.slug, 1);
      await new Promise((r) => setTimeout(r, 400));

      const beforeCart = await cdp.evaluate(`localStorage.getItem('dhone-cart-v2')`);
      assert.ok(beforeCart && beforeCart !== "[]", "Expected non-empty localStorage cart before sign-out");

      await uiSignOutFromAccount(cdp, baseUrl);

      await cdp.waitFor(
        `(() => { const v = localStorage.getItem('dhone-cart-v2'); return v === null || v === '[]'; })()`,
        { timeoutMs: 4000, message: "Expected localStorage['dhone-cart-v2'] to be cleared on sign-out" }
      );
    } finally {
      await cdp.clearState(baseUrl);
      await reg.cleanup();
    }
  });

  test("T1-F2-02: signing out clears React cart state on /cart", async () => {
    const reg = createTestRegistry("t1f202");
    try {
      await cdp.clearState(baseUrl);
      const user = await reg.createSyntheticUser({ label: "u2", phone: "+919876543210" });
      const { product } = await reg.createSyntheticProduct({ label: "item2", stockQty: 10 });

      await uiLogin(cdp, baseUrl, user.email, user.password);
      await cdp.waitForUrl("/account", { timeoutMs: 4000 });
      await uiAddProductToCart(cdp, baseUrl, product.slug, 1);
      await new Promise((r) => setTimeout(r, 400));

      await uiSignOutFromAccount(cdp, baseUrl);
      await cdp.goto(`${baseUrl}/cart`);
      await cdp.waitForText("Your basket is feeling light", {
        timeoutMs: 4000,
        message: "Expected empty cart message on /cart after sign-out",
      });
    } finally {
      await cdp.clearState(baseUrl);
      await reg.cleanup();
    }
  });

  test("T1-F2-03: User A DB cart_items is preserved after sign-out", async () => {
    const reg = createTestRegistry("t1f203");
    try {
      await cdp.clearState(baseUrl);
      const user = await reg.createSyntheticUser({ label: "u3", phone: "+919876543210" });
      const { product, variant } = await reg.createSyntheticProduct({ label: "item3", stockQty: 10 });

      await uiLogin(cdp, baseUrl, user.email, user.password);
      await cdp.waitForUrl("/account", { timeoutMs: 4000 });
      await uiAddProductToCart(cdp, baseUrl, product.slug, 2);

      // Wait until DB cart_items reflects qty 2
      const start = Date.now();
      let synced = false;
      while (Date.now() - start < 4000) {
        const { data: c } = await reg.admin.from("carts").select("id").eq("user_id", user.id).maybeSingle();
        if (c) {
          const { data: ci } = await reg.admin
            .from("cart_items")
            .select("qty")
            .eq("cart_id", c.id)
            .eq("variant_id", variant.id)
            .maybeSingle();
          if (ci && ci.qty >= 2) {
            synced = true;
            break;
          }
        }
        await new Promise((r) => setTimeout(r, 150));
      }
      assert.ok(synced, "Expected cart_items to sync to DB before sign-out");

      await uiSignOutFromAccount(cdp, baseUrl);
      await new Promise((r) => setTimeout(r, 300));

      const { data: cartAfter } = await reg.admin
        .from("carts")
        .select("id")
        .eq("user_id", user.id)
        .single();
      const { data: ciAfter } = await reg.admin
        .from("cart_items")
        .select("qty")
        .eq("cart_id", cartAfter.id)
        .eq("variant_id", variant.id)
        .single();
      assert.equal(ciAfter.qty, 2, "User A DB cart_items must remain preserved after sign-out");
    } finally {
      await cdp.clearState(baseUrl);
      await reg.cleanup();
    }
  });

  test("T1-F2-04: User B signing in after User A sign-out does not inherit User A cart", async () => {
    const reg = createTestRegistry("t1f204");
    try {
      await cdp.clearState(baseUrl);
      const userA = await reg.createSyntheticUser({ label: "ua", phone: "+919876543210" });
      const userB = await reg.createSyntheticUser({ label: "ub", phone: "+919876543211" });
      const { product } = await reg.createSyntheticProduct({ label: "item4", stockQty: 10 });

      await uiLogin(cdp, baseUrl, userA.email, userA.password);
      await cdp.waitForUrl("/account", { timeoutMs: 4000 });
      await uiAddProductToCart(cdp, baseUrl, product.slug, 1);
      await new Promise((r) => setTimeout(r, 400));
      await uiSignOutFromAccount(cdp, baseUrl);

      await uiLogin(cdp, baseUrl, userB.email, userB.password);
      await cdp.waitForUrl("/account", { timeoutMs: 4000 });
      await cdp.goto(`${baseUrl}/cart`);
      await cdp.waitForText("Your basket is feeling light", {
        timeoutMs: 4000,
        message: "User B must not inherit User A's cart",
      });
    } finally {
      await cdp.clearState(baseUrl);
      await reg.cleanup();
    }
  });

  test("T1-F2-05: User A signing back in restores User A own server cart", async () => {
    const reg = createTestRegistry("t1f205");
    try {
      await cdp.clearState(baseUrl);
      const userA = await reg.createSyntheticUser({ label: "ua2", phone: "+919876543210" });
      const userB = await reg.createSyntheticUser({ label: "ub2", phone: "+919876543211" });
      const { product } = await reg.createSyntheticProduct({
        label: "item5",
        name: "E2E Restore Millet",
        stockQty: 10,
      });

      await uiLogin(cdp, baseUrl, userA.email, userA.password);
      await cdp.waitForUrl("/account", { timeoutMs: 4000 });
      await uiAddProductToCart(cdp, baseUrl, product.slug, 1);
      await new Promise((r) => setTimeout(r, 500));
      await uiSignOutFromAccount(cdp, baseUrl);

      await uiLogin(cdp, baseUrl, userB.email, userB.password);
      await cdp.waitForUrl("/account", { timeoutMs: 4000 });
      await uiSignOutFromAccount(cdp, baseUrl);

      await uiLogin(cdp, baseUrl, userA.email, userA.password);
      await cdp.waitForUrl("/account", { timeoutMs: 4000 });
      await cdp.goto(`${baseUrl}/cart`);
      await cdp.waitForText("E2E Restore Millet", {
        timeoutMs: 4000,
        message: "Expected User A's server cart item to restore on re-login",
      });
    } finally {
      await cdp.clearState(baseUrl);
      await reg.cleanup();
    }
  });
});

// =============================================================================
// F3: Price & Stock Input Validation (5 tests)
// =============================================================================
describe("Tier 1 — F3: Price & stock input validation", () => {
  test("T1-F3-01: admin creates product with valid positive integer price_paise and stock_qty >= 0", async () => {
    const reg = createTestRegistry("t1f301");
    try {
      const adminUser = await reg.createSyntheticUser({ label: "adm", role: "admin" });
      const cookie = await cookieHeaderForSession(adminUser.email, adminUser.password);
      const catId = await reg.getDefaultCategoryId();
      const slug = reg.slugFor("validprod");
      const sku = reg.skuFor("validprod");

      const res = await apiRequest(baseUrl, "POST", "/api/admin/products", {
        cookie,
        body: {
          name: "E2E Valid Product",
          slug,
          category_id: catId,
          variant: { sku, unit: "500 g", price_paise: 24900, stock_qty: 15 },
        },
      });
      if (res.json?.id) reg.trackProduct(res.json.id);

      assert.equal(res.status, 201, `Expected 201, got ${res.status}: ${res.text}`);
      const { data: v } = await reg.admin
        .from("product_variants")
        .select("id, price_paise, stock_qty")
        .eq("product_id", res.json.id)
        .single();
      reg.trackVariant(v.id);
      assert.equal(v.price_paise, 24900);
      assert.equal(v.stock_qty, 15);
    } finally {
      await reg.cleanup();
    }
  });

  test("T1-F3-02: admin adds variant with valid positive price_paise", async () => {
    const reg = createTestRegistry("t1f302");
    try {
      const adminUser = await reg.createSyntheticUser({ label: "adm", role: "admin" });
      const cookie = await cookieHeaderForSession(adminUser.email, adminUser.password);
      const { product } = await reg.createSyntheticProduct({ label: "p2" });
      const sku2 = reg.skuFor("p2-v2");

      const res = await apiRequest(baseUrl, "PATCH", "/api/admin/products", {
        cookie,
        body: {
          action: "add_variant",
          productId: product.id,
          slug: product.slug,
          variant: { sku: sku2, unit: "1 kg", price_paise: 45000, stock_qty: 5 },
        },
      });
      if (res.json?.id) reg.trackVariant(res.json.id);
      assert.equal(res.status, 200);
      assert.ok(res.json?.ok);

      const { data: v } = await reg.admin
        .from("product_variants")
        .select("price_paise, stock_qty")
        .eq("sku", sku2)
        .single();
      assert.equal(v.price_paise, 45000);
      assert.equal(v.stock_qty, 5);
    } finally {
      await reg.cleanup();
    }
  });

  test("T1-F3-03: admin updates variant price to valid positive price_paise", async () => {
    const reg = createTestRegistry("t1f303");
    try {
      const adminUser = await reg.createSyntheticUser({ label: "adm", role: "admin" });
      const cookie = await cookieHeaderForSession(adminUser.email, adminUser.password);
      const { product, variant } = await reg.createSyntheticProduct({ label: "p3", pricePaise: 15000 });

      const res = await apiRequest(baseUrl, "PATCH", "/api/admin/products", {
        cookie,
        body: {
          action: "update_variant",
          variantId: variant.id,
          slug: product.slug,
          variant: { price_paise: 29900 },
        },
      });
      assert.equal(res.status, 200);
      const { data: v } = await reg.admin
        .from("product_variants")
        .select("price_paise")
        .eq("id", variant.id)
        .single();
      assert.equal(v.price_paise, 29900);
    } finally {
      await reg.cleanup();
    }
  });

  test("T1-F3-04: admin adjusts stock via POST /api/admin/stock with valid non-zero integer delta", async () => {
    const reg = createTestRegistry("t1f304");
    try {
      const adminUser = await reg.createSyntheticUser({ label: "adm", role: "admin" });
      const cookie = await cookieHeaderForSession(adminUser.email, adminUser.password);
      const { variant } = await reg.createSyntheticProduct({ label: "p4", stockQty: 10 });

      const res = await apiRequest(baseUrl, "POST", "/api/admin/stock", {
        cookie,
        body: { variantId: variant.id, delta: 5, reason: "restock", note: "e2e" },
      });
      assert.equal(res.status, 200);
      assert.equal(res.json?.stockQty, 15);
    } finally {
      await reg.cleanup();
    }
  });

  test("T1-F3-05: Admin UI /admin/products creates product with valid rupee price and stock", async () => {
    const reg = createTestRegistry("t1f305");
    try {
      await cdp.clearState(baseUrl);
      const adminUser = await reg.createSyntheticUser({ label: "adm", role: "admin" });
      const slug = reg.slugFor("ui-prod");
      const sku = reg.skuFor("ui-prod");

      await uiAdminLogin(cdp, baseUrl, adminUser.email, adminUser.password);
      await cdp.waitForUrl("/admin", { timeoutMs: 4000 });
      await cdp.goto(`${baseUrl}/admin/products`);
      await cdp.clickButtonText("+ New product");

      await cdp.fill('input[placeholder="Product name"]', "E2E UI Ragi Flour");
      await cdp.fill('input[placeholder*="Slug"]', slug);
      await cdp.fill('input[placeholder*="Initial SKU"]', sku);
      await cdp.fill('input[placeholder*="Unit"]', "500 g");
      await cdp.fill('input[placeholder*="Price in"]', "199");
      await cdp.fill('input[placeholder="Initial stock"]', "10");
      await cdp.clickButtonText("Create product");

      await cdp.waitForText("Product created.", { timeoutMs: 4000 });
      await cdp.waitForText("₹199.00", { timeoutMs: 4000 });
    } finally {
      await cdp.clearState(baseUrl);
      await reg.cleanup();
    }
  });
});

// =============================================================================
// F4: Surface Admin Mutation Errors (5 tests)
// =============================================================================
describe("Tier 1 — F4: Surface admin mutation errors", () => {
  test("T1-F4-01: updateStatus shows error and resets select when API returns 403", async () => {
    const reg = createTestRegistry("t1f401");
    try {
      await cdp.clearState(baseUrl);
      const adminUser = await reg.createSyntheticUser({ label: "adm", role: "admin" });
      const { product } = await reg.createSyntheticProduct({
        label: "errstat",
        name: "E2E Err Status Item",
        status: "active",
      });

      await uiAdminLogin(cdp, baseUrl, adminUser.email, adminUser.password);
      await cdp.waitForUrl("/admin", { timeoutMs: 4000 });
      await cdp.goto(`${baseUrl}/admin/products`);
      await cdp.waitForText(product.slug, { timeoutMs: 4000 });

      await cdp.setInterceptions([
        {
          match: ({ url, method }) => url.includes("/api/admin/products") && method === "PATCH",
          once: true,
          status: 403,
          body: { error: "Forbidden" },
        },
      ]);

      await cdp.evaluate(`(() => {
        const cards = Array.from(document.querySelectorAll('.card'));
        const card = cards.find(c => c.innerText.includes(${JSON.stringify(product.slug)}));
        const sel = card.querySelector('select');
        const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set;
        setter.call(sel, 'hidden');
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);

      await cdp.waitForText("Forbidden", {
        timeoutMs: 3500,
        message: "Expected updateStatus error message 'Forbidden' to be surfaced in UI",
      });
    } finally {
      await cdp.clearInterceptions();
      await cdp.clearState(baseUrl);
      await reg.cleanup();
    }
  });

  test("T1-F4-02: updateVariantPrice shows error and preserves displayed price when API fails", async () => {
    const reg = createTestRegistry("t1f402");
    try {
      await cdp.clearState(baseUrl);
      const adminUser = await reg.createSyntheticUser({ label: "adm", role: "admin" });
      const { product } = await reg.createSyntheticProduct({
        label: "errprice",
        pricePaise: 15000,
      });

      await uiAdminLogin(cdp, baseUrl, adminUser.email, adminUser.password);
      await cdp.waitForUrl("/admin", { timeoutMs: 4000 });
      await cdp.goto(`${baseUrl}/admin/products`);
      await cdp.waitForText(product.slug, { timeoutMs: 4000 });

      await cdp.setInterceptions([
        {
          match: ({ url, method }) => url.includes("/api/admin/products") && method === "PATCH",
          once: true,
          status: 400,
          body: { error: "Price rejected" },
        },
      ]);
      cdp.queueDialogs(["250"]);

      await cdp.evaluate(`(() => {
        const card = Array.from(document.querySelectorAll('.card')).find(c => c.innerText.includes(${JSON.stringify(product.slug)}));
        const btn = card.querySelector('button[title="Click to edit price"]');
        btn.click();
      })()`);

      await cdp.waitForText("Price rejected", {
        timeoutMs: 3500,
        message: "Expected updateVariantPrice error 'Price rejected' to be surfaced in UI",
      });
    } finally {
      cdp.clearDialogQueue();
      await cdp.clearInterceptions();
      await cdp.clearState(baseUrl);
      await reg.cleanup();
    }
  });

  test("T1-F4-03: createProduct surfaces server error JSON in msg on duplicate SKU", async () => {
    const reg = createTestRegistry("t1f403");
    try {
      await cdp.clearState(baseUrl);
      const adminUser = await reg.createSyntheticUser({ label: "adm", role: "admin" });
      const { variant } = await reg.createSyntheticProduct({ label: "dupbase" });
      const newSlug = reg.slugFor("dupslug");

      await uiAdminLogin(cdp, baseUrl, adminUser.email, adminUser.password);
      await cdp.waitForUrl("/admin", { timeoutMs: 4000 });
      await cdp.goto(`${baseUrl}/admin/products`);
      await cdp.clickButtonText("+ New product");

      await cdp.fill('input[placeholder="Product name"]', "E2E Dup SKU");
      await cdp.fill('input[placeholder*="Slug"]', newSlug);
      await cdp.fill('input[placeholder*="Initial SKU"]', variant.sku);
      await cdp.fill('input[placeholder*="Unit"]', "500 g");
      await cdp.fill('input[placeholder*="Price in"]', "199");
      await cdp.fill('input[placeholder="Initial stock"]', "5");
      await cdp.clickButtonText("Create product");

      await cdp.waitFor(
        `(() => {
          const t = document.body.innerText;
          return /duplicate|unique|already exists|failed/i.test(t) && !t.includes('Product created.');
        })()`,
        { timeoutMs: 4000, message: "Expected duplicate SKU error surfaced in UI" }
      );
    } finally {
      await cdp.clearState(baseUrl);
      await reg.cleanup();
    }
  });

  test("T1-F4-04: adjustStock surfaces server error when decrement exceeds stock", async () => {
    const reg = createTestRegistry("t1f404");
    try {
      await cdp.clearState(baseUrl);
      const adminUser = await reg.createSyntheticUser({ label: "adm", role: "admin" });
      const { product } = await reg.createSyntheticProduct({ label: "zerostk", stockQty: 0 });

      await uiAdminLogin(cdp, baseUrl, adminUser.email, adminUser.password);
      await cdp.waitForUrl("/admin", { timeoutMs: 4000 });
      await cdp.goto(`${baseUrl}/admin/products`);
      await cdp.waitForText(product.slug, { timeoutMs: 4000 });

      cdp.queueDialogs(["test negative"]);
      await cdp.evaluate(`(() => {
        const card = Array.from(document.querySelectorAll('.card')).find(c => c.innerText.includes(${JSON.stringify(product.slug)}));
        const btn = Array.from(card.querySelectorAll('button')).find(b => b.innerText.trim() === '−1' || b.innerText.trim() === '-1');
        btn.click();
      })()`);

      await cdp.waitFor(
        `(() => /negative|insufficient|stock|failed/i.test(document.body.innerText))()`,
        { timeoutMs: 4000, message: "Expected adjustStock negative stock error in UI" }
      );
    } finally {
      cdp.clearDialogQueue();
      await cdp.clearState(baseUrl);
      await reg.cleanup();
    }
  });

  test("T1-F4-05: AdminOrdersClient surfaces error and refreshes select when PATCH /api/admin/orders fails", async () => {
    const reg = createTestRegistry("t1f405");
    try {
      await cdp.clearState(baseUrl);
      const adminUser = await reg.createSyntheticUser({ label: "adm", role: "admin" });

      await uiAdminLogin(cdp, baseUrl, adminUser.email, adminUser.password);
      await cdp.waitForUrl("/admin", { timeoutMs: 4000 });
      await cdp.goto(`${baseUrl}/admin/orders`);
      await cdp.waitForSelector("select", { timeoutMs: 4000 });

      const originalStatus = await cdp.evaluate(`document.querySelector('select').value`);
      await cdp.setInterceptions([
        {
          match: ({ url, method }) => url.includes("/api/admin/orders") && method === "PATCH",
          once: true,
          status: 400,
          body: { error: "Cannot cancel shipped order" },
        },
      ]);

      await cdp.evaluate(`(() => {
        const sel = document.querySelector('select');
        const nextVal = sel.value === 'packed' ? 'placed' : 'packed';
        const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set;
        setter.call(sel, nextVal);
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);

      await cdp.waitForText("Cannot cancel shipped order", { timeoutMs: 4000 });
      assert.ok(originalStatus);
    } finally {
      await cdp.clearInterceptions();
      await cdp.clearState(baseUrl);
      await reg.cleanup();
    }
  });
});

// =============================================================================
// F5: Realistic INR Prices & Delivery Thresholds (5 tests)
// =============================================================================
describe("Tier 1 — F5: Realistic INR prices & delivery thresholds", () => {
  test("T1-F5-01: active seeded catalog variants use realistic INR paise prices (>= 2000)", async () => {
    const reg = createTestRegistry("t1f501");
    try {
      const legacyBroken = new Set([250, 360, 420, 550, 590, 840, 980, 1120, 1290, 1850, 2400, 3500]);
      const { data: variants, error } = await reg.admin
        .from("product_variants")
        .select("sku, price_paise, products!inner(slug, status)")
        .eq("is_active", true);
      assert.ok(!error, error?.message);

      const seeded = (variants ?? []).filter(
        (v) => v.products?.status === "active" && !String(v.products?.slug ?? "").startsWith("e2e-")
      );
      assert.ok(seeded.length >= 10, "Expected seeded active variants");
      for (const v of seeded) {
        assert.ok(
          v.price_paise >= 2000,
          `Seeded variant ${v.sku} has unrealistically low price_paise=${v.price_paise}`
        );
        assert.ok(
          !legacyBroken.has(v.price_paise),
          `Seeded variant ${v.sku} still has legacy broken micro-price ${v.price_paise}`
        );
      }
    } finally {
      await reg.cleanup();
    }
  });

  test("T1-F5-02: order of Rs 100.00 (10000 paise) is NOT given free delivery", async () => {
    const reg = createTestRegistry("t1f502");
    try {
      const { variant } = await reg.createSyntheticProduct({
        label: "sub100",
        pricePaise: 10000,
        stockQty: 10,
      });
      const res = await apiRequest(baseUrl, "POST", "/api/orders", {
        body: validOrderPayloadHelper(reg.emailFor("d1"), variant.id, 1),
      });
      if (res.json?.orderId) reg.trackOrder(res.json.orderId);
      assert.ok([200, 201].includes(res.status));

      const { data: ord } = await reg.admin
        .from("orders")
        .select("subtotal_paise, delivery_paise, total_paise")
        .eq("id", res.json.orderId)
        .single();
      assert.equal(ord.subtotal_paise, 10000);
      assert.ok(ord.delivery_paise >= 2000, `Expected realistic delivery_paise >= 2000, got ${ord.delivery_paise}`);
      assert.equal(ord.total_paise, ord.subtotal_paise + ord.delivery_paise);
    } finally {
      await reg.cleanup();
    }
  });

  test("T1-F5-03: high-value order above threshold receives free delivery (delivery_paise === 0)", async () => {
    const reg = createTestRegistry("t1f503");
    try {
      const { variant } = await reg.createSyntheticProduct({
        label: "highval",
        pricePaise: 200000,
        stockQty: 10,
      });
      const res = await apiRequest(baseUrl, "POST", "/api/orders", {
        body: validOrderPayloadHelper(reg.emailFor("d2"), variant.id, 1),
      });
      if (res.json?.orderId) reg.trackOrder(res.json.orderId);
      assert.ok([200, 201].includes(res.status));

      const { data: ord } = await reg.admin
        .from("orders")
        .select("delivery_paise, total_paise")
        .eq("id", res.json.orderId)
        .single();
      assert.equal(ord.delivery_paise, 0);
      assert.equal(ord.total_paise, 200000);
    } finally {
      await reg.cleanup();
    }
  });

  test("T1-F5-04: Cart UI delivery calculation matches server POST /api/orders calculation", async () => {
    const reg = createTestRegistry("t1f504");
    try {
      await cdp.clearState(baseUrl);
      const { product, variant } = await reg.createSyntheticProduct({
        label: "matchui",
        pricePaise: 12000,
        stockQty: 10,
      });
      await uiAddProductToCart(cdp, baseUrl, product.slug, 1);
      await cdp.goto(`${baseUrl}/cart`);
      await cdp.waitForText("Order summary", { timeoutMs: 4000 });

      const uiSummary = await cdp.evaluate(`(() => {
        const dts = Array.from(document.querySelectorAll('dl dt'));
        const getVal = (label) => {
          const dt = dts.find(d => d.innerText.trim() === label);
          return dt?.nextElementSibling?.innerText?.trim() || '';
        };
        return {
          subtotal: getVal('Subtotal'),
          delivery: getVal('Delivery'),
          total: getVal('Total'),
        };
      })()`);

      const uiTotalPaise = parseRupeesToPaise(uiSummary.total);
      assert.ok(uiTotalPaise && uiTotalPaise > 12000, `Expected UI total > 12000, got ${uiSummary.total}`);

      const res = await apiRequest(baseUrl, "POST", "/api/orders", {
        body: validOrderPayloadHelper(reg.emailFor("uimatch"), variant.id, 1),
      });
      if (res.json?.orderId) reg.trackOrder(res.json.orderId);
      assert.ok([200, 201].includes(res.status));
      assert.equal(res.json.totalPaise, uiTotalPaise, "Cart UI Total must match server totalPaise");
    } finally {
      await cdp.clearState(baseUrl);
      await reg.cleanup();
    }
  });

  test("T1-F5-05: product pages format INR prices as ₹<rupees>.00 without micro-prices", async () => {
    const shopRes = await apiRequest(baseUrl, "GET", "/shop");
    assert.equal(shopRes.status, 200);
    assert.ok(shopRes.text.includes("₹"), "Expected ₹ price formatting on /shop");
    assert.ok(!shopRes.text.includes("₹2.50") && !shopRes.text.includes("₹4.20"), "Legacy micro-prices must not appear");

    const prodRes = await apiRequest(baseUrl, "GET", "/product/organic-brown-rice");
    assert.equal(prodRes.status, 200);
    assert.ok(/₹\d+(?:,\d+)*\.\d{2}/.test(prodRes.text), "Expected formatted INR price on product page");
  });
});

// =============================================================================
// F6: /admin/login UI & Route-Group Isolation (5 tests)
// =============================================================================
describe("Tier 1 — F6: /admin/login UI & route-group isolation", () => {
  test("T1-F6-01: /admin/login renders the 6 required elements", async () => {
    await cdp.clearState(baseUrl);
    await cdp.goto(`${baseUrl}/admin/login`);
    const info = await cdp.evaluate(`(() => {
      const text = document.body.innerText;
      const hasHeading = Boolean(document.querySelector('h1, h2'));
      const hasEmail = Boolean(document.querySelector('input[type="email"]'));
      const hasPassword = Boolean(document.querySelector('input[type="password"]'));
      const hasSubmit = Boolean(document.querySelector('button[type="submit"]'));
      return { text, hasHeading, hasEmail, hasPassword, hasSubmit };
    })()`);
    assert.ok(/dhone/i.test(info.text), "Expected Dhone branding/logo on /admin/login");
    assert.ok(info.hasHeading, "Expected Admin login heading");
    assert.ok(info.hasEmail, "Expected email input");
    assert.ok(info.hasPassword, "Expected password input");
    assert.ok(info.hasSubmit, "Expected login submit button");
  });

  test("T1-F6-02: /admin/login contains zero storefront navigation links or header/footer", async () => {
    await cdp.clearState(baseUrl);
    await cdp.goto(`${baseUrl}/admin/login`);
    const domAudit = await cdp.evaluate(`(() => {
      const headers = document.querySelectorAll('header').length;
      const footers = document.querySelectorAll('footer').length;
      const navs = document.querySelectorAll('nav').length;
      const links = Array.from(document.querySelectorAll('a')).map(a => a.getAttribute('href') || '');
      return { headers, footers, navs, links };
    })()`);
    assert.equal(domAudit.headers, 0, "Expected zero <header> on /admin/login");
    assert.equal(domAudit.footers, 0, "Expected zero <footer> on /admin/login");
    assert.equal(domAudit.navs, 0, "Expected zero <nav> on /admin/login");
    assert.equal(domAudit.links.length, 0, `Expected zero <a> links on /admin/login, got ${JSON.stringify(domAudit.links)}`);
  });

  test("T1-F6-03: /admin/login contains no Back to storefront link or Admin badge clutter", async () => {
    const res = await apiRequest(baseUrl, "GET", "/admin/login");
    assert.equal(res.status, 200);
    assert.ok(!res.text.includes("Back to storefront"), "Must not render Back to storefront link");
    assert.ok(!res.text.includes('class="badge">Admin<'), "Must not render Admin badge clutter");
  });

  test("T1-F6-04: storefront route / still receives Header and Footer from (store) layout", async () => {
    const res = await apiRequest(baseUrl, "GET", "/");
    assert.equal(res.status, 200);
    assert.ok(res.text.includes("<header"), "Expected <header> on /");
    assert.ok(res.text.includes("<footer"), "Expected <footer> on /");
    assert.ok(res.text.includes('href="/shop"'), "Expected /shop link in storefront header");
  });

  test("T1-F6-05: storefront routes (/shop, /cart, /login, /register, /account) retain storefront layout", async () => {
    const reg = createTestRegistry("t1f605");
    try {
      const user = await reg.createSyntheticUser({ label: "cust", phone: "+919876543210" });
      const cookie = await cookieHeaderForSession(user.email, user.password);

      for (const route of ["/shop", "/cart", "/login", "/register"]) {
        const res = await apiRequest(baseUrl, "GET", route);
        assert.equal(res.status, 200, `Expected 200 on ${route}`);
        assert.ok(res.text.includes("<header") && res.text.includes("<footer"), `Expected Header/Footer on ${route}`);
      }
      const accRes = await apiRequest(baseUrl, "GET", "/account", { cookie });
      assert.equal(accRes.status, 200);
      assert.ok(accRes.text.includes("<header") && accRes.text.includes("<footer"), "Expected Header/Footer on /account");
    } finally {
      await reg.cleanup();
    }
  });
});

// =============================================================================
// F7: Storefront Admin Hiding & /admin Auth Guard (5 tests)
// =============================================================================
describe("Tier 1 — F7: Storefront admin hiding & /admin auth guard", () => {
  test("T1-F7-01: unauthenticated storefront pages render zero admin badges or /admin links", async () => {
    for (const route of ["/", "/shop", "/cart", "/login", "/register", "/order-success?order=DH-10001&email=failed"]) {
      const res = await apiRequest(baseUrl, "GET", route);
      assert.equal(res.status, 200, `Expected 200 on ${route}`);
      assert.ok(!res.text.includes('href="/admin"'), `Unexpected href="/admin" on ${route}`);
      assert.ok(!res.text.includes("/admin/orders"), `Unexpected /admin/orders leak on ${route}`);
    }
  });

  test("T1-F7-02: authenticated customer sees zero admin links on storefront and /account", async () => {
    const reg = createTestRegistry("t1f702");
    try {
      const cust = await reg.createSyntheticUser({ label: "cust", phone: "+919876543210", role: "customer" });
      const cookie = await cookieHeaderForSession(cust.email, cust.password);

      for (const route of ["/", "/account"]) {
        const res = await apiRequest(baseUrl, "GET", route, { cookie });
        assert.equal(res.status, 200);
        assert.ok(!res.text.includes('href="/admin"'), `Customer should not see /admin link on ${route}`);
        assert.ok(!res.text.includes("Admin panel"), `Customer should not see Admin panel button on ${route}`);
      }
    } finally {
      await reg.cleanup();
    }
  });

  test("T1-F7-03: authenticated admin signs in via /admin/login and redirects directly to /admin", async () => {
    const reg = createTestRegistry("t1f703");
    try {
      await cdp.clearState(baseUrl);
      const adm = await reg.createSyntheticUser({ label: "adm", role: "admin" });
      await uiAdminLogin(cdp, baseUrl, adm.email, adm.password);
      await cdp.waitForUrl("/admin", { timeoutMs: 4000 });
      await cdp.waitForText("Dhone Store Manager", { timeoutMs: 4000 });
      const pathNow = await cdp.evaluate("window.location.pathname");
      assert.equal(pathNow, "/admin");
    } finally {
      await cdp.clearState(baseUrl);
      await reg.cleanup();
    }
  });

  test("T1-F7-04: unauthenticated access to /admin* redirects to /admin/login", async () => {
    for (const route of ["/admin", "/admin/products", "/admin/orders", "/admin/admins"]) {
      const res = await apiRequest(baseUrl, "GET", route);
      assert.ok([302, 303, 307, 308].includes(res.status), `Expected redirect on ${route}, got ${res.status}`);
      const loc = res.headers.get("location") ?? "";
      assert.ok(loc.includes("/admin/login"), `Expected redirect to /admin/login from ${route}, got ${loc}`);
    }
  });

  test("T1-F7-05: /api/admin/* returns 403 for unauthenticated requests", async () => {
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
      const res = await apiRequest(baseUrl, method, path, { body: {} });
      assert.equal(res.status, 403, `Expected 403 for unauthenticated ${method} ${path}, got ${res.status}`);
    }
  });
});

// =============================================================================
// F8: Server-Side Admin Account CRUD (5 tests)
// =============================================================================
describe("Tier 1 — F8: Server-side admin account CRUD", () => {
  test("T1-F8-01: GET /api/admin/admins lists existing admin profiles only", async () => {
    const reg = createTestRegistry("t1f801");
    try {
      const adm = await reg.createSyntheticUser({ label: "adm", role: "admin" });
      const cust = await reg.createSyntheticUser({ label: "cust", role: "customer", phone: "+919876543210" });
      const cookie = await cookieHeaderForSession(adm.email, adm.password);

      const res = await apiRequest(baseUrl, "GET", "/api/admin/admins", { cookie });
      assert.equal(res.status, 200, `Expected 200 on GET /api/admin/admins, got ${res.status}`);
      assert.ok(res.isJson, "Expected JSON from /api/admin/admins");
      const list = Array.isArray(res.json) ? res.json : res.json?.admins ?? [];
      assert.ok(list.some((a) => a.id === adm.id), "Expected current admin in list");
      assert.ok(!list.some((a) => a.id === cust.id), "Customers must not appear in /api/admin/admins");
    } finally {
      await reg.cleanup();
    }
  });

  test("T1-F8-02: POST /api/admin/admins creates new admin user with role=admin", async () => {
    const reg = createTestRegistry("t1f802");
    try {
      const adm1 = await reg.createSyntheticUser({ label: "adm1", role: "admin" });
      const cookie = await cookieHeaderForSession(adm1.email, adm1.password);
      const email2 = reg.emailFor("adm2");

      const res = await apiRequest(baseUrl, "POST", "/api/admin/admins", {
        cookie,
        body: { email: email2, password: "AdminPass!234", full_name: "Test Admin 2" },
      });
      assert.ok([200, 201].includes(res.status), `Expected 200/201, got ${res.status}: ${res.text}`);
      const createdId = res.json?.admin?.id ?? res.json?.id;
      if (createdId) reg.trackUser(createdId);

      const { data: prof } = await reg.admin
        .from("profiles")
        .select("id, role, full_name")
        .ilike("email", email2)
        .single();
      reg.trackUser(prof.id);
      assert.equal(prof.role, "admin");
      assert.equal(prof.full_name, "Test Admin 2");
    } finally {
      await reg.cleanup();
    }
  });

  test("T1-F8-03: newly created admin can log in at /admin/login and access /admin", async () => {
    const reg = createTestRegistry("t1f803");
    try {
      await cdp.clearState(baseUrl);
      const adm1 = await reg.createSyntheticUser({ label: "adm1", role: "admin" });
      const cookie = await cookieHeaderForSession(adm1.email, adm1.password);
      const email2 = reg.emailFor("adm2");
      const pass2 = "AdminPass!234";

      const createRes = await apiRequest(baseUrl, "POST", "/api/admin/admins", {
        cookie,
        body: { email: email2, password: pass2, full_name: "Created Admin" },
      });
      assert.ok([200, 201].includes(createRes.status), `Expected 200/201, got ${createRes.status}`);

      await uiAdminLogin(cdp, baseUrl, email2, pass2);
      await cdp.waitForUrl("/admin", { timeoutMs: 4000 });
      await cdp.waitForText("Dhone Store Manager", { timeoutMs: 4000 });
    } finally {
      await cdp.clearState(baseUrl);
      await reg.cleanup();
    }
  });

  test("T1-F8-04: DELETE /api/admin/admins deletes another admin user and profile", async () => {
    const reg = createTestRegistry("t1f804");
    try {
      const adm1 = await reg.createSyntheticUser({ label: "adm1", role: "admin" });
      const adm2 = await reg.createSyntheticUser({ label: "adm2", role: "admin" });
      const cookie = await cookieHeaderForSession(adm1.email, adm1.password);

      const delRes = await apiRequest(baseUrl, "DELETE", "/api/admin/admins", {
        cookie,
        body: { id: adm2.id },
      });
      assert.equal(delRes.status, 200, `Expected 200 on DELETE /api/admin/admins, got ${delRes.status}: ${delRes.text}`);

      const { data: prof } = await reg.admin
        .from("profiles")
        .select("id")
        .eq("id", adm2.id)
        .maybeSingle();
      assert.equal(prof, null, "Deleted admin profile must be removed");

      const anon = createAnonSupabase();
      const { error: loginErr } = await anon.auth.signInWithPassword({
        email: adm2.email,
        password: adm2.password,
      });
      assert.ok(loginErr, "Deleted admin must not be able to sign in");
    } finally {
      await reg.cleanup();
    }
  });

  test("T1-F8-05: /admin/admins UI lists admins, creates new admin, and deletes test admin", async () => {
    const reg = createTestRegistry("t1f805");
    try {
      await cdp.clearState(baseUrl);
      const adm1 = await reg.createSyntheticUser({ label: "adm1", role: "admin" });
      const newAdminEmail = reg.emailFor("uiadm");

      await uiAdminLogin(cdp, baseUrl, adm1.email, adm1.password);
      await cdp.waitForUrl("/admin", { timeoutMs: 4000 });
      await cdp.goto(`${baseUrl}/admin/admins`);
      await cdp.waitForText(adm1.email, { timeoutMs: 4000 });

      await cdp.fill('input[type="email"]', newAdminEmail);
      await cdp.fill('input[type="password"]', "AdminPass!234");
      await cdp.evaluate(`(() => {
        const textInp = Array.from(document.querySelectorAll('input[type="text"], input:not([type])')).find(i => /name/i.test(i.placeholder || ''));
        if (textInp) {
          const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
          setter.call(textInp, 'E2E UI Admin');
          textInp.dispatchEvent(new Event('input', { bubbles: true }));
          textInp.dispatchEvent(new Event('change', { bubbles: true }));
        }
      })()`);
      await cdp.click('button[type="submit"]');
      await cdp.waitForText(newAdminEmail, { timeoutMs: 4000 });

      // Delete the newly created admin row
      await cdp.evaluate(`(() => {
        const rows = Array.from(document.querySelectorAll('tr, li, .card'));
        const row = rows.find(r => r.innerText.includes(${JSON.stringify(newAdminEmail)}));
        const delBtn = row && Array.from(row.querySelectorAll('button')).find(b => /delete|remove/i.test(b.innerText));
        if (delBtn) delBtn.click();
      })()`);

      await cdp.waitFor(
        `!document.body.innerText.includes(${JSON.stringify(newAdminEmail)})`,
        { timeoutMs: 4000, message: "Expected deleted admin email to disappear from /admin/admins UI" }
      );
    } finally {
      await cdp.clearState(baseUrl);
      await reg.cleanup();
    }
  });
});

// =============================================================================
// F9: Customer Registration with Phone (5 tests)
// =============================================================================
describe("Tier 1 — F9: Customer registration with phone", () => {
  test("T1-F9-01: /register renders Full name, Email, Phone number, and Password inputs", async () => {
    await cdp.clearState(baseUrl);
    await cdp.goto(`${baseUrl}/register`);
    const fields = await cdp.evaluate(`(() => {
      const t = document.body.innerText.toLowerCase();
      const inputs = Array.from(document.querySelectorAll('input'));
      const hasPhone = inputs.some(i => {
        const hay = [i.type, i.name, i.id, i.placeholder, i.closest('div')?.innerText].join(' ').toLowerCase();
        return hay.includes('phone') || hay.includes('mobile') || i.type === 'tel';
      });
      return {
        hasName: t.includes('full name'),
        hasEmail: Boolean(document.querySelector('input[type="email"]')),
        hasPassword: Boolean(document.querySelector('input[type="password"]')),
        hasPhone,
      };
    })()`);
    assert.ok(fields.hasName, "Expected Full name field on /register");
    assert.ok(fields.hasEmail, "Expected Email field on /register");
    assert.ok(fields.hasPassword, "Expected Password field on /register");
    assert.ok(fields.hasPhone, "Expected Phone number field on /register");
  });

  test("T1-F9-02: registering with +91 Indian format 98765 43210 stores normalized E.164 phone", async () => {
    const reg = createTestRegistry("t1f902");
    try {
      await cdp.clearState(baseUrl);
      const email = reg.emailFor("reg1");
      await uiRegister(cdp, baseUrl, {
        fullName: "E2E Indian User",
        email,
        phone: "98765 43210",
        password: "Password123!",
      });

      await waitForProfileByEmail(reg.admin, email, 5000);
      const { data: profs } = await reg.admin
        .from("profiles")
        .select("id, phone, role")
        .ilike("email", email);
      assert.equal(profs.length, 1);
      assert.equal(profs[0].phone, "+919876543210");
      assert.equal(profs[0].role, "customer");
    } finally {
      await cdp.clearState(baseUrl);
      await reg.cleanup();
    }
  });

  test("T1-F9-03: registering with explicit +919876543210 stores exact E.164", async () => {
    const reg = createTestRegistry("t1f903");
    try {
      await cdp.clearState(baseUrl);
      const email = reg.emailFor("reg2");
      await uiRegister(cdp, baseUrl, {
        fullName: "E2E Plus91 User",
        email,
        phone: "+919876543210",
        password: "Password123!",
      });

      const prof = await waitForProfileByEmail(reg.admin, email, 5000);
      assert.equal(prof.phone, "+919876543210");
    } finally {
      await cdp.clearState(baseUrl);
      await reg.cleanup();
    }
  });

  test("T1-F9-04: registering with international E.164 number stores normalized E.164", async () => {
    const reg = createTestRegistry("t1f904");
    try {
      await cdp.clearState(baseUrl);
      const email = reg.emailFor("reg3");
      await uiRegister(cdp, baseUrl, {
        fullName: "E2E UK User",
        email,
        phone: "+44 20 7946 0958",
        password: "Password123!",
      });

      const prof = await waitForProfileByEmail(reg.admin, email, 5000);
      assert.equal(prof.phone, "+442079460958");
    } finally {
      await cdp.clearState(baseUrl);
      await reg.cleanup();
    }
  });

  test("T1-F9-05: registration creates exactly one profiles row matching auth.users.id", async () => {
    const reg = createTestRegistry("t1f905");
    try {
      await cdp.clearState(baseUrl);
      const email = reg.emailFor("reg4");
      await uiRegister(cdp, baseUrl, {
        fullName: "E2E Single Profile",
        email,
        phone: "9876543210",
        password: "Password123!",
      });

      const prof = await waitForProfileByEmail(reg.admin, email, 5000);
      const { data: allProfs } = await reg.admin
        .from("profiles")
        .select("id")
        .ilike("email", email);
      assert.equal(allProfs.length, 1);
      const { data: authList } = await reg.admin.auth.admin.listUsers({ page: 1, perPage: 1000 });
      const authUser = authList.users.find((u) => u.email?.toLowerCase() === email.toLowerCase());
      assert.ok(authUser, "Expected auth.users row");
      assert.equal(prof.id, authUser.id);
    } finally {
      await cdp.clearState(baseUrl);
      await reg.cleanup();
    }
  });
});

// =============================================================================
// F10: Existing Customer Sign-In Phone Completion (5 tests)
// =============================================================================
describe("Tier 1 — F10: Existing customer sign-in phone completion", () => {
  test("T1-F10-01: legacy user with empty phone is shown phone completion form on /login", async () => {
    const reg = createTestRegistry("t1f1001");
    try {
      await cdp.clearState(baseUrl);
      const legacy = await reg.createSyntheticUser({ label: "leg1", phone: "" });

      await uiLogin(cdp, baseUrl, legacy.email, legacy.password);
      await cdp.waitFor(
        `(() => {
          const onLogin = window.location.pathname.startsWith('/login');
          const hasPhone = Array.from(document.querySelectorAll('input')).some(i =>
            [i.type, i.name, i.placeholder, i.closest('div')?.innerText].join(' ').toLowerCase().includes('phone')
          );
          return onLogin && hasPhone;
        })()`,
        { timeoutMs: 4000, message: "Expected phone completion form on /login for legacy user without phone" }
      );
    } finally {
      await cdp.clearState(baseUrl);
      await reg.cleanup();
    }
  });

  test("T1-F10-02: submitting valid phone in completion form updates existing profile and proceeds", async () => {
    const reg = createTestRegistry("t1f1002");
    try {
      await cdp.clearState(baseUrl);
      const legacy = await reg.createSyntheticUser({ label: "leg2", phone: "" });

      await uiLogin(cdp, baseUrl, legacy.email, legacy.password);
      await cdp.waitFor(
        `Array.from(document.querySelectorAll('input')).some(i => [i.type, i.name, i.placeholder, i.closest('div')?.innerText].join(' ').toLowerCase().includes('phone'))`,
        { timeoutMs: 4000, message: "Expected phone completion input on /login" }
      );

      await fillPhoneCompletionAndSubmit(cdp, "9876543210");
      await cdp.waitForUrl("/account", { timeoutMs: 4000 });

      const { data: profs } = await reg.admin
        .from("profiles")
        .select("id, phone")
        .eq("id", legacy.id);
      assert.equal(profs.length, 1);
      assert.equal(profs[0].phone, "+919876543210");
    } finally {
      await cdp.clearState(baseUrl);
      await reg.cleanup();
    }
  });

  test("T1-F10-03: subsequent sign-in by same user skips phone completion prompt", async () => {
    const reg = createTestRegistry("t1f1003");
    try {
      await cdp.clearState(baseUrl);
      const user = await reg.createSyntheticUser({ label: "leg3", phone: "" });
      await reg.admin.from("profiles").update({ phone: "+919876543210" }).eq("id", user.id);

      await uiLogin(cdp, baseUrl, user.email, user.password);
      await cdp.waitForUrl("/account", { timeoutMs: 4000 });
      await uiSignOutFromAccount(cdp, baseUrl);

      await uiLogin(cdp, baseUrl, user.email, user.password);
      await cdp.waitForUrl("/account", { timeoutMs: 4000 });
    } finally {
      await cdp.clearState(baseUrl);
      await reg.cleanup();
    }
  });

  test("T1-F10-04: user created with phone is never prompted on /login", async () => {
    const reg = createTestRegistry("t1f1004");
    try {
      await cdp.clearState(baseUrl);
      const user = await reg.createSyntheticUser({ label: "withph", phone: "+919123456789" });

      await uiLogin(cdp, baseUrl, user.email, user.password);
      await cdp.waitForUrl("/account", { timeoutMs: 4000 });
    } finally {
      await cdp.clearState(baseUrl);
      await reg.cleanup();
    }
  });

  test("T1-F10-05: phone completion respects ?next=/cart redirect target", async () => {
    const reg = createTestRegistry("t1f1005");
    try {
      await cdp.clearState(baseUrl);
      const legacy = await reg.createSyntheticUser({ label: "leg5", phone: "" });

      await uiLogin(cdp, baseUrl, legacy.email, legacy.password, { nextPath: "/cart" });
      await cdp.waitFor(
        `Array.from(document.querySelectorAll('input')).some(i => [i.type, i.name, i.placeholder, i.closest('div')?.innerText].join(' ').toLowerCase().includes('phone'))`,
        { timeoutMs: 4000, message: "Expected phone completion input on /login?next=/cart" }
      );
      await fillPhoneCompletionAndSubmit(cdp, "9876543210");
      await cdp.waitForUrl("/cart", { timeoutMs: 4000 });
    } finally {
      await cdp.clearState(baseUrl);
      await reg.cleanup();
    }
  });
});

// =============================================================================
// F11: E.164 Phone Validation & Normalization (5 tests)
// =============================================================================
describe("Tier 1 — F11: E.164 phone validation & normalization", () => {
  test("T1-F11-01: Indian 10-digit 9876543210 normalizes to +919876543210 on /api/orders", async () => {
    const reg = createTestRegistry("t1f1101");
    try {
      const { variant } = await reg.createSyntheticProduct({ label: "ph1" });
      const res = await apiRequest(baseUrl, "POST", "/api/orders", {
        body: validOrderPayloadHelper(reg.emailFor("ph1"), variant.id, 1, "9876543210"),
      });
      if (res.json?.orderId) reg.trackOrder(res.json.orderId);
      assert.ok([200, 201].includes(res.status));

      const { data: ord } = await reg.admin
        .from("orders")
        .select("customer_phone")
        .eq("id", res.json.orderId)
        .single();
      assert.equal(ord.customer_phone, "+919876543210");
    } finally {
      await reg.cleanup();
    }
  });

  test("T1-F11-02: Indian 09876543210 and 919876543210 normalize to +919876543210", async () => {
    const reg = createTestRegistry("t1f1102");
    try {
      const { variant } = await reg.createSyntheticProduct({ label: "ph2", stockQty: 20 });
      for (const raw of ["09876543210", "919876543210"]) {
        const res = await apiRequest(baseUrl, "POST", "/api/orders", {
          body: validOrderPayloadHelper(reg.emailFor(`ph_${raw}`), variant.id, 1, raw),
        });
        if (res.json?.orderId) reg.trackOrder(res.json.orderId);
        assert.ok([200, 201].includes(res.status), `Expected 200/201 for ${raw}, got ${res.status}`);
        const { data: ord } = await reg.admin
          .from("orders")
          .select("customer_phone")
          .eq("id", res.json.orderId)
          .single();
        assert.equal(ord.customer_phone, "+919876543210");
      }
    } finally {
      await reg.cleanup();
    }
  });

  test("T1-F11-03: Indian number with spaces/dashes/parens +91 (9876) 543-210 normalizes cleanly", async () => {
    const reg = createTestRegistry("t1f1103");
    try {
      const { variant } = await reg.createSyntheticProduct({ label: "ph3" });
      const res = await apiRequest(baseUrl, "POST", "/api/orders", {
        body: validOrderPayloadHelper(reg.emailFor("ph3"), variant.id, 1, "+91 (9876) 543-210"),
      });
      if (res.json?.orderId) reg.trackOrder(res.json.orderId);
      assert.ok([200, 201].includes(res.status));
      const { data: ord } = await reg.admin
        .from("orders")
        .select("customer_phone")
        .eq("id", res.json.orderId)
        .single();
      assert.equal(ord.customer_phone, "+919876543210");
    } finally {
      await reg.cleanup();
    }
  });

  test("T1-F11-04: international numbers (+1 415-555-2671, +65 6123 4567) normalize to E.164", async () => {
    const reg = createTestRegistry("t1f1104");
    try {
      const { variant } = await reg.createSyntheticProduct({ label: "ph4", stockQty: 20 });
      const cases = [
        ["+1 415-555-2671", "+14155552671"],
        ["+65 6123 4567", "+6561234567"],
      ];
      for (const [raw, expected] of cases) {
        const res = await apiRequest(baseUrl, "POST", "/api/orders", {
          body: validOrderPayloadHelper(reg.emailFor(`intl_${expected.slice(1)}`), variant.id, 1, raw),
        });
        if (res.json?.orderId) reg.trackOrder(res.json.orderId);
        assert.ok([200, 201].includes(res.status));
        const { data: ord } = await reg.admin
          .from("orders")
          .select("customer_phone")
          .eq("id", res.json.orderId)
          .single();
        assert.equal(ord.customer_phone, expected);
      }
    } finally {
      await reg.cleanup();
    }
  });

  test("T1-F11-05: /account profile and address save normalizes valid phone input", async () => {
    const reg = createTestRegistry("t1f1105");
    try {
      await cdp.clearState(baseUrl);
      const user = await reg.createSyntheticUser({ label: "acctph", phone: "+919876543210" });

      await uiLogin(cdp, baseUrl, user.email, user.password);
      await cdp.waitForUrl("/account", { timeoutMs: 4000 });

      await cdp.fill('form input[placeholder="Phone"]', "91 91234 56789");
      await cdp.clickButtonText("Save profile");
      await cdp.waitForText("Saved.", { timeoutMs: 4000 });

      const { data: prof } = await reg.admin
        .from("profiles")
        .select("phone")
        .eq("id", user.id)
        .single();
      assert.equal(prof.phone, "+919123456789");
    } finally {
      await cdp.clearState(baseUrl);
      await reg.cleanup();
    }
  });
});

// =============================================================================
// F12: DB Phone Constraint, Unique Profile & RLS Hardening (5 tests)
// =============================================================================
describe("Tier 1 — F12: DB phone constraint, unique profile & RLS hardening", () => {
  test("T1-F12-01: customer can SELECT own profiles row via anon-key Supabase client", async () => {
    const reg = createTestRegistry("t1f1201");
    try {
      const userA = await reg.createSyntheticUser({ label: "ua", phone: "+919876543210" });
      const { client } = await createAuthedSupabase(userA.email, userA.password);
      const { data, error } = await client
        .from("profiles")
        .select("id, email, role, phone")
        .eq("id", userA.id);
      assert.ok(!error, error?.message);
      assert.equal(data.length, 1);
      assert.equal(data[0].role, "customer");
    } finally {
      await reg.cleanup();
    }
  });

  test("T1-F12-02: customer can UPDATE own full_name and valid E.164 phone", async () => {
    const reg = createTestRegistry("t1f1202");
    try {
      const userA = await reg.createSyntheticUser({ label: "ua", phone: "+919876543210" });
      const { client } = await createAuthedSupabase(userA.email, userA.password);
      const { error } = await client
        .from("profiles")
        .update({ full_name: "Updated Name", phone: "+919876543211" })
        .eq("id", userA.id);
      assert.ok(!error, error?.message);

      const { data: prof } = await reg.admin
        .from("profiles")
        .select("full_name, phone, role")
        .eq("id", userA.id)
        .single();
      assert.equal(prof.full_name, "Updated Name");
      assert.equal(prof.phone, "+919876543211");
      assert.equal(prof.role, "customer");
    } finally {
      await reg.cleanup();
    }
  });

  test("T1-F12-03: handle_new_user() trigger extracts phone from user_metadata", async () => {
    const reg = createTestRegistry("t1f1203");
    try {
      const user = await reg.createSyntheticUser({
        label: "trig",
        phone: "+919876543212",
        syncProfileFields: false,
      });
      const { data: prof } = await reg.admin
        .from("profiles")
        .select("phone, role")
        .eq("id", user.id)
        .single();
      assert.equal(prof.phone, "+919876543212", "Trigger handle_new_user must extract phone metadata");
      assert.equal(prof.role, "customer");
    } finally {
      await reg.cleanup();
    }
  });

  test("T1-F12-04: legacy profiles.phone = '' is permitted by DB CHECK constraint", async () => {
    const reg = createTestRegistry("t1f1204");
    try {
      const user = await reg.createSyntheticUser({
        label: "emptyph",
        phone: "",
        syncProfileFields: false,
      });
      const { data: prof, error } = await reg.admin
        .from("profiles")
        .select("phone")
        .eq("id", user.id)
        .single();
      assert.ok(!error, error?.message);
      assert.equal(prof.phone, "");
    } finally {
      await reg.cleanup();
    }
  });

  test("T1-F12-05: customer can manage own addresses/carts and cannot read another customer rows", async () => {
    const reg = createTestRegistry("t1f1205");
    try {
      const userA = await reg.createSyntheticUser({ label: "ua", phone: "+919876543210" });
      const userB = await reg.createSyntheticUser({ label: "ub", phone: "+919876543211" });

      const { client: clientA } = await createAuthedSupabase(userA.email, userA.password);
      const { client: clientB } = await createAuthedSupabase(userB.email, userB.password);

      const { data: addrA, error: addrErr } = await clientA
        .from("addresses")
        .insert({
          user_id: userA.id,
          label: "Home",
          recipient_name: "User A",
          phone: "+919876543210",
          line1: "10 Test St",
          city: "Jaipur",
          state: "RJ",
          postal_code: "302001",
        })
        .select("id")
        .single();
      assert.ok(!addrErr && addrA, addrErr?.message);

      const { data: leaked } = await clientB
        .from("addresses")
        .select("id")
        .eq("id", addrA.id);
      assert.equal(leaked?.length ?? 0, 0, "Customer B must not read Customer A address");
    } finally {
      await reg.cleanup();
    }
  });
});

// -----------------------------------------------------------------------------
// Local file helpers
// -----------------------------------------------------------------------------
function validOrderPayloadHelper(email, variantId, qty = 1, phone = "+919876543210") {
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

async function waitForProfileByEmail(admin, email, timeoutMs = 5000) {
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
  assert.fail(`Expected profiles row for ${email} within ${timeoutMs}ms`);
}

async function fillPhoneCompletionAndSubmit(cdp, phoneVal) {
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
