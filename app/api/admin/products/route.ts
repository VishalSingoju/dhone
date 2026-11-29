import { revalidatePath } from "next/cache";
import { NextResponse } from "next/server";
import { requireAdminSession } from "@/lib/admin-auth";
import { isValidNonNegInt, isValidPricePaise } from "@/lib/admin-products";
import { createAdminClient } from "@/lib/supabase/admin";
import { hasAdminConfig } from "@/lib/supabase/config";

const ALLOWED_PRODUCT_STATUSES = new Set(["active", "draft", "archived"]);

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function nonEmptyString(v: unknown): v is string {
  return typeof v === "string" && v.trim().length > 0;
}

function revalidateStorefront(slug?: string) {
  revalidatePath("/");
  revalidatePath("/shop");
  if (slug) revalidatePath(`/product/${slug}`);
}

export async function POST(request: Request) {
  const session = await requireAdminSession();
  if (!session) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  if (!hasAdminConfig()) return NextResponse.json({ error: "Missing service key" }, { status: 503 });

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }
  if (!isPlainObject(rawBody)) {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }

  const { name, slug, category_id, variant } = rawBody;
  if (
    !nonEmptyString(name) ||
    !nonEmptyString(slug) ||
    !nonEmptyString(category_id) ||
    !isPlainObject(variant) ||
    !nonEmptyString(variant.sku) ||
    !nonEmptyString(variant.unit)
  ) {
    return NextResponse.json({ error: "Name, slug, category, SKU, and unit are required." }, { status: 400 });
  }

  if (!isValidPricePaise(variant.price_paise)) {
    return NextResponse.json({ error: "Price must be a positive integer in paise." }, { status: 400 });
  }

  const initialStock = variant.stock_qty === undefined ? 0 : variant.stock_qty;
  if (!isValidNonNegInt(initialStock)) {
    return NextResponse.json({ error: "Stock quantity must be a non-negative integer." }, { status: 400 });
  }

  const lowStockAt = variant.low_stock_at === undefined ? 5 : variant.low_stock_at;
  if (!isValidNonNegInt(lowStockAt)) {
    return NextResponse.json({ error: "Low stock threshold must be a non-negative integer." }, { status: 400 });
  }

  const admin = createAdminClient();
  const { data: product, error: prodErr } = await admin
    .from("products")
    .insert({
      name: name.trim(),
      slug: slug.trim().toLowerCase(),
      description: typeof rawBody.description === "string" ? rawBody.description.trim() : "",
      category_id: category_id.trim(),
      origin: typeof rawBody.origin === "string" ? rawBody.origin.trim() : "",
      certification: typeof rawBody.certification === "string" ? rawBody.certification.trim() : "",
      tags: Array.isArray(rawBody.tags) ? rawBody.tags : [],
      emoji: nonEmptyString(rawBody.emoji) ? rawBody.emoji.trim() : "🌿",
      image_url: typeof rawBody.image_url === "string" ? rawBody.image_url.trim() : "",
      bestseller: Boolean(rawBody.bestseller),
      status: "active",
    })
    .select("id, slug")
    .single();

  if (prodErr || !product) {
    return NextResponse.json({ error: prodErr?.message ?? "Failed to create product" }, { status: 400 });
  }

  const { data: createdVariant, error: varErr } = await admin
    .from("product_variants")
    .insert({
      product_id: product.id,
      sku: variant.sku.trim().toUpperCase(),
      unit: variant.unit.trim(),
      price_paise: variant.price_paise,
      stock_qty: initialStock,
      low_stock_at: lowStockAt,
      sort_order: 1,
    })
    .select("id")
    .single();

  if (varErr || !createdVariant) {
    await admin.from("products").delete().eq("id", product.id);
    return NextResponse.json({ error: varErr?.message ?? "Failed to create variant" }, { status: 400 });
  }

  if (initialStock > 0) {
    await admin.from("stock_movements").insert({
      variant_id: createdVariant.id,
      delta: initialStock,
      reason: "restock",
      note: "Initial stock",
      actor_id: session.userId,
    });
  }

  revalidateStorefront(product.slug);
  return NextResponse.json({ id: product.id }, { status: 201 });
}

export async function PATCH(request: Request) {
  const session = await requireAdminSession();
  if (!session) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  if (!hasAdminConfig()) return NextResponse.json({ error: "Missing service key" }, { status: 503 });

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }
  if (!isPlainObject(rawBody) || !nonEmptyString(rawBody.action)) {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }

  const action = rawBody.action;
  const slug = nonEmptyString(rawBody.slug) ? rawBody.slug.trim() : undefined;
  const admin = createAdminClient();

  if (action === "update_product") {
    if (!nonEmptyString(rawBody.productId) || !isPlainObject(rawBody.fields)) {
      return NextResponse.json({ error: "Invalid product update payload." }, { status: 400 });
    }
    const fields = rawBody.fields;
    if ("status" in fields && (!nonEmptyString(fields.status) || !ALLOWED_PRODUCT_STATUSES.has(fields.status.trim()))) {
      return NextResponse.json({ error: "Invalid product status." }, { status: 400 });
    }
    if ("name" in fields && !nonEmptyString(fields.name)) {
      return NextResponse.json({ error: "Product name cannot be empty." }, { status: 400 });
    }

    const allowed = ["name", "description", "origin", "certification", "bestseller", "status", "image_url", "emoji"];
    const update: Record<string, unknown> = { updated_at: new Date().toISOString() };
    for (const k of allowed) {
      if (k in fields) update[k] = fields[k];
    }
    const { error } = await admin.from("products").update(update).eq("id", rawBody.productId.trim());
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });
    revalidateStorefront(slug);
    return NextResponse.json({ ok: true });
  }

  if (action === "add_variant") {
    const variant = rawBody.variant;
    if (
      !nonEmptyString(rawBody.productId) ||
      !isPlainObject(variant) ||
      !nonEmptyString(variant.sku) ||
      !nonEmptyString(variant.unit)
    ) {
      return NextResponse.json({ error: "Product, SKU, and unit are required." }, { status: 400 });
    }
    if (!isValidPricePaise(variant.price_paise)) {
      return NextResponse.json({ error: "Price must be a positive integer in paise." }, { status: 400 });
    }
    const stock = variant.stock_qty === undefined ? 0 : variant.stock_qty;
    if (!isValidNonNegInt(stock)) {
      return NextResponse.json({ error: "Stock quantity must be a non-negative integer." }, { status: 400 });
    }
    const lowStockAt = variant.low_stock_at === undefined ? 5 : variant.low_stock_at;
    if (!isValidNonNegInt(lowStockAt)) {
      return NextResponse.json({ error: "Low stock threshold must be a non-negative integer." }, { status: 400 });
    }

    const { data: v, error } = await admin
      .from("product_variants")
      .insert({
        product_id: rawBody.productId.trim(),
        sku: variant.sku.trim().toUpperCase(),
        unit: variant.unit.trim(),
        price_paise: variant.price_paise,
        stock_qty: stock,
        low_stock_at: lowStockAt,
        sort_order: 10,
      })
      .select("id")
      .single();
    if (error || !v) return NextResponse.json({ error: error?.message ?? "Variant error" }, { status: 400 });
    if (stock > 0) {
      await admin.from("stock_movements").insert({
        variant_id: v.id,
        delta: stock,
        reason: "restock",
        note: "Initial variant stock",
        actor_id: session.userId,
      });
    }
    revalidateStorefront(slug);
    return NextResponse.json({ ok: true, id: v.id });
  }

  if (action === "update_variant") {
    const variant = rawBody.variant;
    if (!nonEmptyString(rawBody.variantId) || !isPlainObject(variant)) {
      return NextResponse.json({ error: "Invalid variant update payload." }, { status: 400 });
    }
    const update: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (variant.unit !== undefined) {
      if (!nonEmptyString(variant.unit)) {
        return NextResponse.json({ error: "Unit cannot be empty." }, { status: 400 });
      }
      update.unit = variant.unit.trim();
    }
    if (variant.price_paise !== undefined) {
      if (!isValidPricePaise(variant.price_paise)) {
        return NextResponse.json({ error: "Price must be a positive integer in paise." }, { status: 400 });
      }
      update.price_paise = variant.price_paise;
    }
    if (variant.low_stock_at !== undefined) {
      if (!isValidNonNegInt(variant.low_stock_at)) {
        return NextResponse.json({ error: "Low stock threshold must be a non-negative integer." }, { status: 400 });
      }
      update.low_stock_at = variant.low_stock_at;
    }
    if (variant.is_active !== undefined) {
      if (typeof variant.is_active !== "boolean") {
        return NextResponse.json({ error: "Invalid active flag." }, { status: 400 });
      }
      update.is_active = variant.is_active;
    }
    const { error } = await admin.from("product_variants").update(update).eq("id", rawBody.variantId.trim());
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });
    revalidateStorefront(slug);
    return NextResponse.json({ ok: true });
  }

  if (action === "remove_product") {
    if (!nonEmptyString(rawBody.productId)) {
      return NextResponse.json({ error: "Product ID is required." }, { status: 400 });
    }
    const productId = rawBody.productId.trim();
    const { count } = await admin
      .from("order_items")
      .select("id", { count: "exact", head: true })
      .eq("product_id", productId);

    if ((count ?? 0) > 0) {
      await admin.from("products").update({ status: "archived", updated_at: new Date().toISOString() }).eq("id", productId);
    } else {
      await admin.from("products").delete().eq("id", productId);
    }
    revalidateStorefront(slug);
    return NextResponse.json({ ok: true, archived: (count ?? 0) > 0 });
  }

  return NextResponse.json({ error: "Invalid action" }, { status: 400 });
}
