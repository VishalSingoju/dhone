import crypto from "node:crypto";
import { createServerClient } from "@supabase/ssr";
import { createClient } from "@supabase/supabase-js";
import { getRequiredEnv } from "./env.mjs";

export function createAdminSupabase() {
  const { supabaseUrl, serviceRoleKey } = getRequiredEnv();
  return createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export function createAnonSupabase() {
  const { supabaseUrl, anonKey } = getRequiredEnv();
  return createClient(supabaseUrl, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export async function createAuthedSupabase(email, password) {
  const client = createAnonSupabase();
  const { data, error } = await client.auth.signInWithPassword({ email, password });
  if (error || !data.user) {
    throw new Error(`createAuthedSupabase failed: ${error?.message ?? "no user"}`);
  }
  return { client, user: data.user, session: data.session };
}

/**
 * Builds an authentic Cookie header using @supabase/ssr createServerClient
 * so Next.js middleware & Route Handlers recognize the session identically to a browser.
 */
export async function cookieHeaderForSession(email, password) {
  const { supabaseUrl, anonKey } = getRequiredEnv();
  const jar = new Map();

  const ssr = createServerClient(supabaseUrl, anonKey, {
    cookies: {
      getAll() {
        return Array.from(jar.entries()).map(([name, value]) => ({ name, value }));
      },
      setAll(cookiesToSet) {
        for (const { name, value } of cookiesToSet) {
          if (!value) jar.delete(name);
          else jar.set(name, value);
        }
      },
    },
  });

  const { data, error } = await ssr.auth.signInWithPassword({ email, password });
  if (error || !data.session) {
    throw new Error(`cookieHeaderForSession signIn failed: ${error?.message ?? "no session"}`);
  }

  return Array.from(jar.entries())
    .map(([name, value]) => `${name}=${encodeURIComponent(value)}`)
    .join("; ");
}

export async function getTableCounts() {
  const admin = createAdminSupabase();
  const [products, variants, profiles, orders, users] = await Promise.all([
    admin.from("products").select("id", { count: "exact", head: true }),
    admin.from("product_variants").select("id", { count: "exact", head: true }),
    admin.from("profiles").select("id", { count: "exact", head: true }),
    admin.from("orders").select("id", { count: "exact", head: true }),
    admin.auth.admin.listUsers({ page: 1, perPage: 1000 }),
  ]);
  return {
    products: products.count ?? -1,
    variants: variants.count ?? -1,
    profiles: profiles.count ?? -1,
    orders: orders.count ?? -1,
    users: users.data?.users?.length ?? -1,
  };
}

export function createTestRegistry(prefix = "e2e") {
  const admin = createAdminSupabase();
  const runTag = `${prefix}_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`.toLowerCase();
  const slugTag = runTag.replace(/[^a-z0-9-]/g, "-");

  const userIds = new Set();
  const productIds = new Set();
  const variantIds = new Set();
  const orderIds = new Set();
  const trackedEmails = new Set();
  const trackedSlugs = new Set();

  let defaultCategoryId = null;

  async function getDefaultCategoryId() {
    if (defaultCategoryId) return defaultCategoryId;
    const { data, error } = await admin
      .from("categories")
      .select("id")
      .order("sort_order", { ascending: true })
      .limit(1)
      .single();
    if (error || !data) {
      throw new Error(`Could not fetch default category: ${error?.message ?? "none"}`);
    }
    defaultCategoryId = data.id;
    return defaultCategoryId;
  }

  function emailFor(label) {
    const clean = String(label).replace(/[^a-z0-9._-]/gi, "").toLowerCase() || "u";
    const email = `e2e+${runTag}+${clean}@example.com`;
    trackedEmails.add(email.toLowerCase());
    return email;
  }

  function slugFor(label) {
    const clean = String(label).replace(/[^a-z0-9-]/gi, "-").toLowerCase() || "item";
    const slug = `e2e-${slugTag}-${clean}`;
    trackedSlugs.add(slug);
    return slug;
  }

  function skuFor(label) {
    const clean = String(label).replace(/[^a-z0-9-]/gi, "-").toUpperCase() || "ITEM";
    return `E2E-${slugTag.toUpperCase()}-${clean}`;
  }

  async function createSyntheticUser({
    label = "cust",
    password = "TestPass!234",
    fullName = "E2E Test User",
    phone = "",
    role = "customer",
    emailConfirm = true,
    syncProfileFields = true,
  } = {}) {
    const email = emailFor(label);
    const { data, error } = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: emailConfirm,
      user_metadata: {
        full_name: fullName,
        ...(phone ? { phone } : {}),
      },
    });
    if (error || !data.user) {
      throw new Error(`Failed creating synthetic user: ${error?.message ?? "unknown"}`);
    }
    userIds.add(data.user.id);

    if (syncProfileFields) {
      const updates = { role };
      if (phone) updates.phone = phone;
      const { error: profErr } = await admin
        .from("profiles")
        .update(updates)
        .eq("id", data.user.id);
      if (profErr) {
        throw new Error(`Failed syncing synthetic profile: ${profErr.message}`);
      }
    }

    return { id: data.user.id, email, password, fullName, phone, role };
  }

  async function createSyntheticProduct({
    label = "prod",
    name,
    pricePaise = 15000,
    stockQty = 20,
    lowStockAt = 5,
    status = "active",
    unit = "500 g",
    categoryId,
  } = {}) {
    const catId = categoryId ?? (await getDefaultCategoryId());
    const slug = slugFor(label);
    const sku = skuFor(label);
    const prodName = name ?? `E2E Organic ${label}`;

    const { data: product, error: prodErr } = await admin
      .from("products")
      .insert({
        name: prodName,
        slug,
        description: "Synthetic E2E test product",
        category_id: catId,
        origin: "E2E Farm",
        certification: "Test Organic",
        tags: ["e2e"],
        emoji: "🌾",
        image_url: "",
        bestseller: false,
        status,
      })
      .select("id, slug, name, status")
      .single();

    if (prodErr || !product) {
      throw new Error(`Failed creating synthetic product: ${prodErr?.message ?? "unknown"}`);
    }
    productIds.add(product.id);

    const { data: variant, error: varErr } = await admin
      .from("product_variants")
      .insert({
        product_id: product.id,
        sku,
        unit,
        price_paise: pricePaise,
        stock_qty: stockQty,
        low_stock_at: lowStockAt,
        sort_order: 1,
        is_active: true,
      })
      .select("id, sku, unit, price_paise, stock_qty")
      .single();

    if (varErr || !variant) {
      throw new Error(`Failed creating synthetic variant: ${varErr?.message ?? "unknown"}`);
    }
    variantIds.add(variant.id);

    return { product, variant, categoryId: catId };
  }

  function trackOrder(orderId) {
    if (orderId) orderIds.add(orderId);
  }

  function trackProduct(productId) {
    if (productId) productIds.add(productId);
  }

  function trackVariant(variantId) {
    if (variantId) variantIds.add(variantId);
  }

  function trackUser(userId) {
    if (userId) userIds.add(userId);
  }

  function trackEmail(email) {
    if (email) trackedEmails.add(String(email).toLowerCase());
  }

  function trackSlug(slug) {
    if (slug) trackedSlugs.add(String(slug).toLowerCase());
  }

  async function cleanup() {
    const errors = [];

    // 1. Discover any orders/products/users matching runTag or tracked emails/slugs
    try {
      const { data: tagOrders } = await admin
        .from("orders")
        .select("id")
        .ilike("customer_email", `%${runTag}%`);
      for (const o of tagOrders ?? []) orderIds.add(o.id);

      for (const email of trackedEmails) {
        const { data: emailOrders } = await admin
          .from("orders")
          .select("id")
          .ilike("customer_email", email);
        for (const o of emailOrders ?? []) orderIds.add(o.id);
      }
    } catch (e) {
      errors.push(`sweep orders: ${e.message}`);
    }

    try {
      const { data: tagProds } = await admin
        .from("products")
        .select("id")
        .ilike("slug", `e2e-${slugTag}%`);
      for (const p of tagProds ?? []) productIds.add(p.id);

      for (const slug of trackedSlugs) {
        const { data: slugProds } = await admin
          .from("products")
          .select("id")
          .eq("slug", slug);
        for (const p of slugProds ?? []) productIds.add(p.id);
      }

      if (productIds.size > 0) {
        const { data: vars } = await admin
          .from("product_variants")
          .select("id")
          .in("product_id", Array.from(productIds));
        for (const v of vars ?? []) variantIds.add(v.id);
      }
    } catch (e) {
      errors.push(`sweep products: ${e.message}`);
    }

    try {
      const { data: listRes } = await admin.auth.admin.listUsers({ page: 1, perPage: 1000 });
      for (const u of listRes?.users ?? []) {
        const em = (u.email ?? "").toLowerCase();
        if (em.includes(runTag) || trackedEmails.has(em)) {
          userIds.add(u.id);
        }
      }
    } catch (e) {
      errors.push(`sweep users: ${e.message}`);
    }

    if (userIds.size > 0) {
      try {
        const { data: userOrders } = await admin
          .from("orders")
          .select("id")
          .in("user_id", Array.from(userIds));
        for (const o of userOrders ?? []) orderIds.add(o.id);
      } catch (e) {
        errors.push(`sweep user orders: ${e.message}`);
      }
    }

    // 2. Deterministic FK-ordered deletion
    const allOrderIds = Array.from(orderIds);
    if (allOrderIds.length > 0) {
      const { error: smErr } = await admin
        .from("stock_movements")
        .delete()
        .in("order_id", allOrderIds);
      if (smErr) errors.push(`delete stock_movements(orders): ${smErr.message}`);

      const { error: emErr } = await admin
        .from("email_logs")
        .delete()
        .in("order_id", allOrderIds);
      if (emErr) errors.push(`delete email_logs: ${emErr.message}`);

      const { error: ordErr } = await admin
        .from("orders")
        .delete()
        .in("id", allOrderIds);
      if (ordErr) errors.push(`delete orders: ${ordErr.message}`);
    }

    const allVariantIds = Array.from(variantIds);
    if (allVariantIds.length > 0) {
      const { error: smvErr } = await admin
        .from("stock_movements")
        .delete()
        .in("variant_id", allVariantIds);
      if (smvErr) errors.push(`delete stock_movements(variants): ${smvErr.message}`);

      const { error: ciErr } = await admin
        .from("cart_items")
        .delete()
        .in("variant_id", allVariantIds);
      if (ciErr) errors.push(`delete cart_items: ${ciErr.message}`);
    }

    const allProductIds = Array.from(productIds);
    if (allProductIds.length > 0) {
      const { error: prodErr } = await admin
        .from("products")
        .delete()
        .in("id", allProductIds);
      if (prodErr) errors.push(`delete products: ${prodErr.message}`);
    }

    for (const uid of userIds) {
      try {
        await admin.from("stock_movements").delete().eq("actor_id", uid);
        await admin.from("addresses").delete().eq("user_id", uid);
        await admin.from("carts").delete().eq("user_id", uid);
        const { error: delErr } = await admin.auth.admin.deleteUser(uid);
        if (delErr && !String(delErr.message).toLowerCase().includes("not found")) {
          errors.push(`deleteUser(${uid}): ${delErr.message}`);
        }
      } catch (e) {
        errors.push(`deleteUser(${uid}): ${e.message}`);
      }
    }

    orderIds.clear();
    variantIds.clear();
    productIds.clear();
    userIds.clear();
    trackedEmails.clear();
    trackedSlugs.clear();

    if (errors.length > 0) {
      throw new Error(`E2E cleanup errors:\n${errors.join("\n")}`);
    }
  }

  return {
    admin,
    runTag,
    slugTag,
    emailFor,
    slugFor,
    skuFor,
    getDefaultCategoryId,
    createSyntheticUser,
    createSyntheticProduct,
    trackOrder,
    trackProduct,
    trackVariant,
    trackUser,
    trackEmail,
    trackSlug,
    cleanup,
  };
}
