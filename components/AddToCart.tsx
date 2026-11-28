"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { formatPaise } from "@/lib/cart";
import type { Product } from "@/lib/catalog";
import { useCart } from "./CartProvider";

export default function AddToCart({ product }: { product: Product }) {
  const { add } = useCart();
  const initial =
    product.variants.find((v) => v.stock_qty > 0) ?? product.variants[0];
  const [selectedId, setSelectedId] = useState(initial?.id ?? "");
  const [qty, setQty] = useState(1);
  const [added, setAdded] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  const variant =
    product.variants.find((v) => v.id === selectedId) ?? product.variants[0];

  if (!variant) {
    return <p className="mt-6 text-sm text-clay">Currently unavailable.</p>;
  }

  const outOfStock = variant.stock_qty <= 0;
  const maxQty = Math.max(1, variant.stock_qty);

  return (
    <div className="mt-4">
      <p className="text-3xl font-bold text-mud">
        {formatPaise(variant.price_paise)}
      </p>

      {product.variants.length > 0 && (
        <div className="mt-5">
          <p className="text-xs font-semibold uppercase tracking-wide text-mud/70">
            Pack size
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            {product.variants.map((v) => {
              const active = v.id === variant.id;
              return (
                <button
                  key={v.id}
                  type="button"
                  onClick={() => {
                    setSelectedId(v.id);
                    setQty(1);
                  }}
                  className={`rounded-btn border px-3 py-2 text-sm font-semibold transition ${
                    active
                      ? "border-mud bg-mustard text-mud-deep"
                      : "border-mud/20 bg-white text-mud hover:bg-mustard-cream"
                  }`}
                >
                  {v.unit}
                  {v.stock_qty <= 0 ? " (Out)" : ""}
                </button>
              );
            })}
          </div>
        </div>
      )}

      <p className="mt-3 text-xs font-medium text-mud/80">
        {outOfStock
          ? "Out of stock"
          : variant.stock_qty <= variant.low_stock_at
            ? `Only ${variant.stock_qty} left in stock`
            : `In stock (${variant.stock_qty} available)`}
      </p>

      <div className="mt-6 flex flex-wrap items-center gap-4">
        <div className="flex items-center rounded-btn border border-mud/30 bg-white">
          <button
            aria-label="Decrease quantity"
            disabled={outOfStock}
            className="px-4 py-3 text-lg text-mud disabled:opacity-40"
            onClick={() => setQty((q) => Math.max(1, q - 1))}
          >
            −
          </button>
          <span className="w-8 text-center font-semibold">{qty}</span>
          <button
            aria-label="Increase quantity"
            disabled={outOfStock || qty >= maxQty}
            className="px-4 py-3 text-lg text-mud disabled:opacity-40"
            onClick={() => setQty((q) => Math.min(maxQty, q + 1))}
          >
            +
          </button>
        </div>
        <button
          disabled={outOfStock}
          className="btn-primary disabled:cursor-not-allowed disabled:opacity-50"
          onClick={() => {
            if (outOfStock) return;
            add(
              {
                variantId: variant.id,
                productId: product.id,
                productSlug: product.slug,
                productName: product.name,
                unit: variant.unit,
                sku: variant.sku,
                pricePaise: variant.price_paise,
                stockQty: variant.stock_qty,
                emoji: product.emoji,
                imageUrl: product.image_url,
              },
              qty
            );
            setAdded(true);
            if (timerRef.current) clearTimeout(timerRef.current);
            timerRef.current = setTimeout(() => setAdded(false), 1800);
          }}
        >
          {outOfStock ? "Out of stock" : added ? "Added ✓" : "Add to cart"}
        </button>
        {added && (
          <Link href="/cart" className="text-sm font-semibold text-mud underline">
            View cart
          </Link>
        )}
      </div>
    </div>
  );
}
