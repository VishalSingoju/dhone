import { NextResponse } from "next/server";
import { getProducts } from "@/lib/catalog";
import type { CartItemDetail } from "@/lib/cart";

export async function POST(request: Request) {
  let body: { variantIds?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ items: {} }, { status: 400 });
  }

  const ids = Array.isArray(body.variantIds)
    ? body.variantIds.filter((id): id is string => typeof id === "string" && id.length > 0)
    : [];

  if (ids.length === 0) {
    return NextResponse.json({ items: {} });
  }

  const wanted = new Set(ids);
  const products = await getProducts();
  const items: Record<string, CartItemDetail> = {};

  for (const p of products) {
    for (const v of p.variants) {
      if (!wanted.has(v.id)) continue;
      items[v.id] = {
        variantId: v.id,
        productId: p.id,
        productSlug: p.slug,
        productName: p.name,
        unit: v.unit,
        sku: v.sku,
        pricePaise: v.price_paise,
        stockQty: v.stock_qty,
        emoji: p.emoji,
        imageUrl: p.image_url,
      };
    }
  }

  return NextResponse.json({ items });
}
