"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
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
  const skipPersistRef = useRef(false);
  const authEpochRef = useRef(0);
  const readyRef = useRef(false);
  const preReadyAddedRef = useRef<CartLine[]>([]);
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const isSignedInRef = useRef(isSignedIn);
  isSignedInRef.current = isSignedIn;

  const persistLocal = useCallback((next: CartLine[]) => {
    try {
      if (next.length === 0) localStorage.removeItem(KEY);
      else localStorage.setItem(KEY, JSON.stringify(next));
    } catch {}
  }, []);

  const resolveDetails = useCallback(async (lines: CartLine[], epoch?: number) => {
    if (lines.length === 0) return;
    try {
      const res = await fetch("/api/cart/resolve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ variantIds: lines.map((l) => l.variantId) }),
      });
      if (!res.ok) return;
      if (epoch !== undefined && authEpochRef.current !== epoch) return;
      const data = (await res.json()) as { items?: Record<string, CartItemDetail> };
      if (epoch !== undefined && authEpochRef.current !== epoch) return;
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
      const epoch = authEpochRef.current;
      const supabase = createClient();
      let initialLines = localLines;
      let signedIn = false;

      if (supabase) {
        const {
          data: { session },
        } = await supabase.auth.getSession();
        if (!active || authEpochRef.current !== epoch) return;
        if (session?.user) {
          signedIn = true;
          try {
            const res = await fetch("/api/cart");
            if (!active || authEpochRef.current !== epoch) return;
            if (res.ok) {
              const data = (await res.json()) as { lines?: CartLine[] };
              if (!active || authEpochRef.current !== epoch) return;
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

      if (!active || authEpochRef.current !== epoch) return;
      isSignedInRef.current = signedIn;
      const mergedInitial = mergeCartLines(initialLines, preReadyAddedRef.current);
      preReadyAddedRef.current = [];
      itemsRef.current = mergedInitial;
      readyRef.current = true;
      setIsSignedIn(signedIn);
      setItems(mergedInitial);
      persistLocal(mergedInitial);
      setReady(true);
      void resolveDetails(mergedInitial, epoch);
    }

    init();

    const supabase = createClient();
    const sub = supabase?.auth.onAuthStateChange(async (event: string) => {
      if (!active) return;
      if (event === "SIGNED_IN") {
        const epoch = ++authEpochRef.current;
        const currentLocal = (() => {
          try {
            return parseCart(localStorage.getItem(KEY));
          } catch {
            return [];
          }
        })();
        try {
          const res = await fetch("/api/cart");
          if (!active || authEpochRef.current !== epoch) return;
          if (res.ok) {
            const data = (await res.json()) as { lines?: CartLine[] };
            if (!active || authEpochRef.current !== epoch) return;
            const merged = mergeCartLines(
              mergeCartLines(data.lines ?? [], currentLocal),
              preReadyAddedRef.current
            );
            preReadyAddedRef.current = [];
            skipPersistRef.current = true;
            isSignedInRef.current = true;
            readyRef.current = true;
            itemsRef.current = merged;
            setIsSignedIn(true);
            setItems(merged);
            persistLocal(merged);
            setReady(true);
            void resolveDetails(merged, epoch);
            await fetch("/api/cart", {
              method: "PUT",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ lines: merged }),
            });
          } else {
            isSignedInRef.current = true;
            setIsSignedIn(true);
            setReady(true);
          }
        } catch {
          if (active && authEpochRef.current === epoch) {
            isSignedInRef.current = true;
            setIsSignedIn(true);
            setReady(true);
          }
        }
      } else if (event === "SIGNED_OUT") {
        authEpochRef.current += 1;
        if (itemsRef.current.length > 0 || isSignedInRef.current) {
          skipPersistRef.current = true;
        }
        isSignedInRef.current = false;
        readyRef.current = true;
        preReadyAddedRef.current = [];
        itemsRef.current = [];
        setIsSignedIn(false);
        setItems([]);
        setDetails({});
        setReady(true);
        persistLocal([]);
      }
    });

    return () => {
      active = false;
      sub?.data.subscription.unsubscribe();
    };
  }, [resolveDetails, persistLocal]);

  // Persist localStorage and server cart on changes after hydration.
  useEffect(() => {
    if (!ready) return;
    if (skipPersistRef.current) {
      skipPersistRef.current = false;
      return;
    }
    try {
      if (items.length === 0) localStorage.removeItem(KEY);
      else localStorage.setItem(KEY, JSON.stringify(items));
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
        if (!readyRef.current) {
          preReadyAddedRef.current = mergeCartLines(preReadyAddedRef.current, [
            { variantId: item.variantId, qty: n },
          ]);
        }
        setDetails((prev) => ({ ...prev, [item.variantId]: item }));
        setItems((prev) => {
          const found = prev.find((i) => i.variantId === item.variantId);
          const nextQty = Math.min(item.stockQty, (found?.qty ?? 0) + n);
          const next = found
            ? prev.map((i) =>
                i.variantId === item.variantId ? { ...i, qty: nextQty } : i
              )
            : [...prev, { variantId: item.variantId, qty: nextQty }];
          itemsRef.current = next;
          persistLocal(next);
          return next;
        });
      },
      setQty: (variantId, qty) => {
        const n = Math.floor(qty);
        setItems((prev) => {
          const next =
            n <= 0
              ? prev.filter((i) => i.variantId !== variantId)
              : prev.map((i) => (i.variantId === variantId ? { ...i, qty: n } : i));
          itemsRef.current = next;
          persistLocal(next);
          return next;
        });
      },
      remove: (variantId) =>
        setItems((prev) => {
          const next = prev.filter((i) => i.variantId !== variantId);
          itemsRef.current = next;
          persistLocal(next);
          return next;
        }),
      clear: () => {
        preReadyAddedRef.current = [];
        itemsRef.current = [];
        persistLocal([]);
        setItems([]);
      },
    };
  }, [items, details, ready, persistLocal]);

  return <CartContext.Provider value={value}>{children}</CartContext.Provider>;
}

export function useCart() {
  const ctx = useContext(CartContext);
  if (!ctx) throw new Error("useCart must be used inside CartProvider");
  return ctx;
}
