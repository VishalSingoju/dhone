"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import {
  CartItemDetail,
  CartLine,
  DetailedCartLine,
  mergeCartLines,
  parseCart,
} from "@/lib/cart";
import { createClient } from "@/lib/supabase/client";

type CartContextType = {
  lines: DetailedCartLine[];
  rawLines: CartLine[];
  count: number;
  subtotalPaise: number;
  ready: boolean;
  add: (item: CartItemDetail, qty?: number) => void;
  setQty: (variantId: string, qty: number) => void;
  remove: (variantId: string) => void;
  clear: () => void;
};

const CartContext = createContext<CartContextType | null>(null);
const KEY = "dhone-cart-v2";

export function CartProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = useState<CartLine[]>([]);
  const [details, setDetails] = useState<Record<string, CartItemDetail>>({});
  const [ready, setReady] = useState(false);
  const [isSignedIn, setIsSignedIn] = useState(false);

  const resolveDetails = useCallback(async (lines: CartLine[]) => {
    if (lines.length === 0) return;
    try {
      const res = await fetch("/api/cart/resolve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ variantIds: lines.map((l) => l.variantId) }),
      });
      if (!res.ok) return;
      const data = (await res.json()) as { items?: Record<string, CartItemDetail> };
      if (data.items) {
        setDetails((prev) => ({ ...prev, ...data.items }));
      }
    } catch {}
  }, []);

  // Load initial localStorage cart and sync with server cart when signed in.
  useEffect(() => {
    let active = true;
    const localLines = (() => {
      try {
        return parseCart(localStorage.getItem(KEY));
      } catch {
        return [];
      }
    })();

    async function init() {
      const supabase = createClient();
      let initialLines = localLines;
      let signedIn = false;

      if (supabase) {
        const {
          data: { session },
        } = await supabase.auth.getSession();
        if (session?.user) {
          signedIn = true;
          try {
            const res = await fetch("/api/cart");
            if (res.ok) {
              const data = (await res.json()) as { lines?: CartLine[] };
              initialLines = mergeCartLines(data.lines ?? [], localLines);
              if (localLines.length > 0) {
                await fetch("/api/cart", {
                  method: "PUT",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ lines: initialLines }),
                });
              }
            }
          } catch {}
        }
      }

      if (!active) return;
      setIsSignedIn(signedIn);
      setItems(initialLines);
      await resolveDetails(initialLines);
      if (active) setReady(true);
    }

    init();

    const supabase = createClient();
    const sub = supabase?.auth.onAuthStateChange(async (event: string) => {
      if (!active) return;
      if (event === "SIGNED_IN") {
        setIsSignedIn(true);
        const currentLocal = (() => {
          try {
            return parseCart(localStorage.getItem(KEY));
          } catch {
            return [];
          }
        })();
        try {
          const res = await fetch("/api/cart");
          if (res.ok) {
            const data = (await res.json()) as { lines?: CartLine[] };
            const merged = mergeCartLines(data.lines ?? [], currentLocal);
            setItems(merged);
            await resolveDetails(merged);
            await fetch("/api/cart", {
              method: "PUT",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ lines: merged }),
            });
          }
        } catch {}
      } else if (event === "SIGNED_OUT") {
        setIsSignedIn(false);
      }
    });

    return () => {
      active = false;
      sub?.data.subscription.unsubscribe();
    };
  }, [resolveDetails]);

  // Persist localStorage and server cart on changes after hydration.
  useEffect(() => {
    if (!ready) return;
    try {
      localStorage.setItem(KEY, JSON.stringify(items));
    } catch {}
    if (isSignedIn) {
      fetch("/api/cart", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lines: items }),
      }).catch(() => {});
    }
  }, [items, ready, isSignedIn]);

  const value = useMemo<CartContextType>(() => {
    const lines: DetailedCartLine[] = items.flatMap((l) => {
      const item = details[l.variantId];
      return item ? [{ item, qty: l.qty }] : [];
    });

    return {
      lines,
      rawLines: items,
      count: lines.reduce((s, l) => s + l.qty, 0),
      subtotalPaise: lines.reduce((s, l) => s + l.qty * l.item.pricePaise, 0),
      ready,
      add: (item, qty = 1) => {
        const n = Math.floor(qty);
        if (n <= 0 || item.stockQty <= 0) return;
        setDetails((prev) => ({ ...prev, [item.variantId]: item }));
        setItems((prev) => {
          const found = prev.find((i) => i.variantId === item.variantId);
          const nextQty = Math.min(item.stockQty, (found?.qty ?? 0) + n);
          if (found) {
            return prev.map((i) =>
              i.variantId === item.variantId ? { ...i, qty: nextQty } : i
            );
          }
          return [...prev, { variantId: item.variantId, qty: nextQty }];
        });
      },
      setQty: (variantId, qty) => {
        const n = Math.floor(qty);
        setItems((prev) =>
          n <= 0
            ? prev.filter((i) => i.variantId !== variantId)
            : prev.map((i) => (i.variantId === variantId ? { ...i, qty: n } : i))
        );
      },
      remove: (variantId) =>
        setItems((prev) => prev.filter((i) => i.variantId !== variantId)),
      clear: () => setItems([]),
    };
  }, [items, details, ready]);

  return <CartContext.Provider value={value}>{children}</CartContext.Provider>;
}

export function useCart() {
  const ctx = useContext(CartContext);
  if (!ctx) throw new Error("useCart must be used inside CartProvider");
  return ctx;
}
