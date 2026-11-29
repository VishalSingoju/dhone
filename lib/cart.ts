export const FREE_DELIVERY_PAISE = 49900;
export const DELIVERY_FEE_PAISE = 4900;

export type CartLine = { variantId: string; qty: number };

export type CartItemDetail = {
  variantId: string;
  productId: string;
  productSlug: string;
  productName: string;
  unit: string;
  sku: string;
  pricePaise: number;
  stockQty: number;
  emoji: string;
  imageUrl: string;
};

export type DetailedCartLine = {
  item: CartItemDetail;
  qty: number;
};

export function formatPaise(paise: number, currency = "₹"): string {
  return `${currency}${(paise / 100).toFixed(2)}`;
}

export function calcDeliveryPaise(subtotalPaise: number): number {
  return subtotalPaise <= 0 || subtotalPaise >= FREE_DELIVERY_PAISE
    ? 0
    : DELIVERY_FEE_PAISE;
}

/** Parse and sanitize persisted cart JSON, merging duplicates and dropping invalid entries. */
export function parseCart(raw: string | null): CartLine[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const merged = new Map<string, number>();
    for (const entry of parsed) {
      if (typeof entry !== "object" || entry === null) continue;
      const { variantId, qty } = entry as Partial<CartLine>;
      if (typeof variantId !== "string" || !variantId || typeof qty !== "number" || !Number.isFinite(qty)) {
        continue;
      }
      const wholeQty = Math.floor(qty);
      if (wholeQty <= 0) continue;
      merged.set(variantId, (merged.get(variantId) ?? 0) + wholeQty);
    }
    return Array.from(merged, ([variantId, qty]) => ({ variantId, qty }));
  } catch {
    return [];
  }
}

/** Merge local guest cart lines into server cart lines, summing overlapping variant quantities. */
export function mergeCartLines(primary: CartLine[], extra: CartLine[]): CartLine[] {
  const merged = new Map<string, number>();
  for (const line of [...primary, ...extra]) {
    const wholeQty = Math.floor(line.qty);
    if (!line.variantId || wholeQty <= 0) continue;
    merged.set(line.variantId, (merged.get(line.variantId) ?? 0) + wholeQty);
  }
  return Array.from(merged, ([variantId, qty]) => ({ variantId, qty }));
}
