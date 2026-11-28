import { revalidatePath } from "next/cache";
import { NextResponse } from "next/server";
import { requireAdminSession } from "@/lib/admin-auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { hasAdminConfig } from "@/lib/supabase/config";

function revalidateStorefront(slug?: string) {
  revalidatePath("/");
  revalidatePath("/shop");
  if (slug) revalidatePath(`/product/${slug}`);
}

export async function POST(request: Request) {
  const session = await requireAdminSession();
  if (!session) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  if (!hasAdminConfig()) return NextResponse.json({ error: "Missing service key" }, { status: 503 });

  const body = (await request.json()) as {
    name?: string;
    slug?: string;
    description?: string;
    category_id?: string;
    origin?: string;
    certification?: string;
    tags?: string[];
    emoji?: string;
    image_url?: string;
    bestseller?: boolean;
    variant?: {
      sku?: string;
      unit?: string;
      price_paise?: number;
      stock_qty?: number;
      low_stock_at?: number;
    };
  };

  if (!body.name?.trim() || !body.slug?.trim() || !body.category_id || !body.variant?.sku?.trim() || !body.variant?.unit?.trim()) {
    return NextResponse.json({ error: "Name, slug, category, SKU, and unit are required." }, { status: 400 });
  }

  const admin = createAdminClient();
  const { data: product, error: prodErr } = await admin
    .from("products")
    .insert({
      name: body.name.trim(),
      slug: body.slug.trim().toLowerCase(),
      description: body.description?.trim() ?? "",
      category_id: body.category_id,
      origin: body.origin?.trim() ?? "",
      certification: body.certification?.trim() ?? "",
      tags: Array.isArray(body.tags) ? body.tags : [],
      emoji: body.emoji?.trim() || "🌿",
      image_url: body.image_url?.trim() ?? "",
      bestseller: Boolean(body.bestseller),
      status: "active",
    })
    .select("id, slug")
    .single();

  if (prodErr || !product) {
    return NextResponse.json({ error: prodErr?.message ?? "Failed to create product" }, { status: 400 });
  }

  const initialStock = Math.max(0, Math.floor(body.variant.stock_qty ?? 0));
  const { data: variant, error: varErr } = await admin
    .from("product_variants")
    .insert({
      product_id: product.id,
      sku: body.variant.sku.trim().toUpperCase(),
      unit: body.variant.unit.trim(),
      price_paise: Math.max(0, Math.floor(body.variant.price_paise ?? 0)),
      stock_qty: initialStock,
      low_stock_at: Math.max(0, Math.floor(body.variant.low_stock_at ?? 5)),
      sort_order: 1,
    })
    .select("id")
    .single();

  if (varErr || !variant) {
    await admin.from("products").delete().eq("id", product.id);
    return NextResponse.json({ error: varErr?.message ?? "Failed to create variant" }, { status: 400 });
  }

  if (initialStock > 0) {
    await admin.from("stock_movements").insert({
      variant_id: variant.id,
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

  const body = (await request.json()) as {
    action?: "update_product" | "add_variant" | "update_variant" | "remove_product";
    productId?: string;
    slug?: string;
    fields?: Record<string, unknown>;
    variantId?: string;
    variant?: {
      sku?: string;
      unit?: string;
      price_paise?: number;
      stock_qty?: number;
      low_stock_at?: number;
      is_active?: boolean;
    };
  };

  const admin = createAdminClient();

  if (body.action === "update_product" && body.productId && body.fields) {
    const allowed = ["name", "description", "origin", "certification", "bestseller", "status", "image_url", "emoji"];
    const update: Record<string, unknown> = { updated_at: new Date().toISOString() };
    for (const k of allowed) {
      if (k in body.fields) update[k] = body.fields[k];
    }
    const { error } = await admin.from("products").update(update).eq("id", body.productId);
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });
    revalidateStorefront(body.slug);
    return NextResponse.json({ ok: true });
  }

  if (body.action === "add_variant" && body.productId && body.variant?.sku && body.variant?.unit) {
    const stock = Math.max(0, Math.floor(body.variant.stock_qty ?? 0));
    const { data: v, error } = await admin
      .from("product_variants")
      .insert({
        product_id: body.productId,
        sku: body.variant.sku.trim().toUpperCase(),
        unit: body.variant.unit.trim(),
        price_paise: Math.max(0, Math.floor(body.variant.price_paise ?? 0)),
        stock_qty: stock,
        low_stock_at: Math.max(0, Math.floor(body.variant.low_stock_at ?? 5)),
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
    revalidateStorefront(body.slug);
    return NextResponse.json({ ok: true, id: v.id });
  }

  if (body.action === "update_variant" && body.variantId && body.variant) {
    const update: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (body.variant.unit !== undefined) update.unit = body.variant.unit.trim();
    if (body.variant.price_paise !== undefined) update.price_paise = Math.max(0, Math.floor(body.variant.price_paise));
    if (body.variant.low_stock_at !== undefined) update.low_stock_at = Math.max(0, Math.floor(body.variant.low_stock_at));
    if (body.variant.is_active !== undefined) update.is_active = body.variant.is_active;
    const { error } = await admin.from("product_variants").update(update).eq("id", body.variantId);
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });
    revalidateStorefront(body.slug);
    return NextResponse.json({ ok: true });
  }

  if (body.action === "remove_product" && body.productId) {
    const { count } = await admin
      .from("order_items")
      .select("id", { count: "exact", head: true })
      .eq("product_id", body.productId);

    if ((count ?? 0) > 0) {
      await admin.from("products").update({ status: "archived", updated_at: new Date().toISOString() }).eq("id", body.productId);
    } else {
      await admin.from("products").delete().eq("id", body.productId);
    }
    revalidateStorefront(body.slug);
    return NextResponse.json({ ok: true, archived: (count ?? 0) > 0 });
  }

  return NextResponse.json({ error: "Invalid action" }, { status: 400 });
}
