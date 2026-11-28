"use client";

import Link from "next/link";
import { formatPaise } from "@/lib/cart";
import type { Product } from "@/lib/catalog";
import { useCart } from "./CartProvider";
import MediaThumb from "./MediaThumb";

export default function ProductCard({ product }: { product: Product }) {
  const { add } = useCart();
  const primary =
    product.variants.find((v) => v.stock_qty > 0) ?? product.variants[0];
  const inStock = Boolean(primary && primary.stock_qty > 0);

  return (
    <div className="card group flex flex-col overflow-hidden transition hover:-translate-y-1 hover:shadow-lg">
      <Link
        href={`/product/${product.slug}`}
        className="relative flex h-44 items-center justify-center overflow-hidden bg-mustard-cream text-7xl"
      >
        <MediaThumb
          src={product.image_url}
          alt={product.name}
          fallback={product.emoji}
          imgClassName="h-full w-full object-cover transition group-hover:scale-105"
          fallbackClassName="transition group-hover:scale-110"
        />
        <span className="badge absolute left-3 top-3 bg-white">
          {inStock ? "Organic" : "Out of stock"}
        </span>
      </Link>
      <div className="flex flex-1 flex-col p-4">
        <p className="text-xs text-mud/70">{product.category}</p>
        <Link
          href={`/product/${product.slug}`}
          className="mt-1 font-heading text-lg font-semibold leading-snug text-mud-deep"
        >
          {product.name}
        </Link>
        {primary && (
          <p className="text-sm text-mud/70">
            {primary.unit}
            {product.variants.length > 1 ? ` · ${product.variants.length} sizes` : ""}
          </p>
        )}
        <div className="mt-auto flex items-center justify-between pt-4">
          <span className="text-lg font-bold text-mud">
            {primary ? formatPaise(primary.price_paise) : "—"}
          </span>
          <button
            disabled={!inStock}
            onClick={() => {
              if (!primary || !inStock) return;
              add({
                variantId: primary.id,
                productId: product.id,
                productSlug: product.slug,
                productName: product.name,
                unit: primary.unit,
                sku: primary.sku,
                pricePaise: primary.price_paise,
                stockQty: primary.stock_qty,
                emoji: product.emoji,
                imageUrl: product.image_url,
              });
            }}
            className="rounded-btn bg-mustard px-4 py-2 text-sm font-semibold text-mud-deep transition hover:bg-mustard-dark hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
          >
            {inStock ? "Add" : "Sold out"}
          </button>
        </div>
      </div>
    </div>
  );
}
