"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import MediaThumb from "@/components/MediaThumb";
import { useCart } from "@/components/CartProvider";
import { calcDeliveryPaise, formatPaise, FREE_DELIVERY_PAISE } from "@/lib/cart";
import { MAX_ORDER_LINE_QTY } from "@/lib/orders";
import { createClient } from "@/lib/supabase/client";

type SavedAddr = {
  id: string;
  label: string;
  recipient_name: string;
  phone: string;
  line1: string;
  line2: string;
  city: string;
  state: string;
  postal_code: string;
};

type PendingOrder = {
  orderId: string;
  orderNumber: string;
  holdExpiresAt: string;
  totalPaise: number;
};

declare global {
  interface Window {
    turnstile?: {
      render: (
        el: HTMLElement,
        opts: {
          sitekey: string;
          callback: (token: string) => void;
          "expired-callback"?: () => void;
          "error-callback"?: () => void;
        }
      ) => string;
      reset: (widgetId?: string) => void;
      remove?: (widgetId: string) => void;
    };
  }
}

const TURNSTILE_SITE_KEY = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY?.trim() ?? "";

export default function CartPage() {
  const { lines, subtotalPaise, ready, setQty, remove, clear } = useCart();
  const router = useRouter();

  const [isSignedIn, setIsSignedIn] = useState(false);
  const [savedAddrs, setSavedAddrs] = useState<SavedAddr[]>([]);
  const [selectedAddrId, setSelectedAddrId] = useState<string | null>(null);
  const [useNewAddress, setUseNewAddress] = useState(true);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [line1, setLine1] = useState("");
  const [line2, setLine2] = useState("");
  const [city, setCity] = useState("");
  const [state, setState] = useState("");
  const [postalCode, setPostalCode] = useState("");
  const [saveAddress, setSaveAddress] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [pendingOrder, setPendingOrder] = useState<PendingOrder | null>(null);
  const [completedOrder, setCompletedOrder] = useState<string | null>(null);
  const [turnstileToken, setTurnstileToken] = useState("");
  const [error, setError] = useState("");
  const turnstileRef = useRef<HTMLDivElement | null>(null);
  const widgetIdRef = useRef<string | null>(null);

  useEffect(() => {
    const supabase = createClient();
    if (!supabase) return;

    supabase.auth.getUser().then(async ({ data }: { data: { user: { id: string; email?: string } | null } }) => {
      const user = data.user;
      if (!user) return;
      setIsSignedIn(true);
      const [{ data: prof }, { data: addrs }] = await Promise.all([
        supabase.from("profiles").select("full_name, email, phone").eq("id", user.id).maybeSingle(),
        supabase
          .from("addresses")
          .select("id, label, recipient_name, phone, line1, line2, city, state, postal_code")
          .eq("user_id", user.id)
          .order("created_at", { ascending: false }),
      ]);
      if (prof) {
        setName(prof.full_name || "");
        setEmail(prof.email || user.email || "");
        setPhone(prof.phone || "");
      } else if (user.email) {
        setEmail(user.email);
      }
      const list = (addrs ?? []) as SavedAddr[];
      setSavedAddrs(list);
      if (list[0]) {
        applyAddress(list[0]);
        setUseNewAddress(false);
        setSaveAddress(false);
      }
    });
  }, []);

  useEffect(() => {
    if (!TURNSTILE_SITE_KEY || pendingOrder || lines.length === 0) return;

    let cancelled = false;
    function renderWidget() {
      if (cancelled || !turnstileRef.current || !window.turnstile || widgetIdRef.current) return;
      widgetIdRef.current = window.turnstile.render(turnstileRef.current, {
        sitekey: TURNSTILE_SITE_KEY,
        callback: (token) => setTurnstileToken(token),
        "expired-callback": () => setTurnstileToken(""),
        "error-callback": () => setTurnstileToken(""),
      });
    }

    if (window.turnstile) {
      renderWidget();
    } else {
      const script = document.createElement("script");
      script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
      script.async = true;
      script.defer = true;
      script.onload = renderWidget;
      document.head.appendChild(script);
    }

    return () => {
      cancelled = true;
      if (widgetIdRef.current && window.turnstile?.remove) {
        window.turnstile.remove(widgetIdRef.current);
      }
      widgetIdRef.current = null;
    };
  }, [pendingOrder, lines.length]);

  function applyAddress(a: SavedAddr) {
    setSelectedAddrId(a.id);
    setUseNewAddress(false);
    setSaveAddress(false);
    if (a.recipient_name) setName(a.recipient_name);
    if (a.phone) setPhone(a.phone);
    setLine1(a.line1);
    setLine2(a.line2);
    setCity(a.city);
    setState(a.state);
    setPostalCode(a.postal_code);
  }

  function startNewAddress() {
    setSelectedAddrId(null);
    setUseNewAddress(true);
    setSaveAddress(true);
    setLine1("");
    setLine2("");
    setCity("");
    setState("");
    setPostalCode("");
  }

  const deliveryPaise = calcDeliveryPaise(subtotalPaise);
  const totalPaise = subtotalPaise + deliveryPaise;

  async function placeOrder(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setSubmitting(true);
    try {
      const res = await fetch("/api/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          customerName: name,
          customerEmail: email,
          customerPhone: phone,
          address: { line1, line2, city, state, postalCode },
          items: lines.map((l) => ({ variantId: l.item.variantId, qty: l.qty })),
          saveAddress: isSignedIn && saveAddress,
          turnstileToken: TURNSTILE_SITE_KEY ? turnstileToken : undefined,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        orderId?: string;
        orderNumber?: string;
        holdExpiresAt?: string;
        totalPaise?: number;
        error?: string;
      };
      if (!res.ok || !data.orderId || !data.orderNumber) {
        setError(data.error ?? "Failed to place order.");
        if (widgetIdRef.current && window.turnstile) {
          window.turnstile.reset(widgetIdRef.current);
          setTurnstileToken("");
        }
        setSubmitting(false);
        return;
      }
      setPendingOrder({
        orderId: data.orderId,
        orderNumber: data.orderNumber,
        holdExpiresAt: data.holdExpiresAt ?? "",
        totalPaise: data.totalPaise ?? totalPaise,
      });
      setSubmitting(false);
    } catch {
      setError("Network error while placing order.");
      setSubmitting(false);
    }
  }

  async function confirmPendingOrder() {
    if (!pendingOrder) return;
    setError("");
    setConfirming(true);
    try {
      const res = await fetch("/api/orders/confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          orderId: pendingOrder.orderId,
          orderNumber: pendingOrder.orderNumber,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        orderNumber?: string;
        emailSent?: boolean;
        error?: string;
      };
      if (!res.ok) {
        if (res.status === 404 || res.status === 409 || res.status === 410) {
          setPendingOrder(null);
          setTurnstileToken("");
        }
        setError(data.error ?? "Failed to confirm order.");
        setConfirming(false);
        return;
      }
      const confirmedNumber = data.orderNumber ?? pendingOrder.orderNumber;
      setCompletedOrder(confirmedNumber);
      clear();
      const emailState = data.emailSent ? "sent" : "failed";
      router.push(
        `/order-success?order=${encodeURIComponent(confirmedNumber)}&email=${emailState}`
      );
    } catch {
      setError("Network error while confirming order.");
      setConfirming(false);
    }
  }

  if (!ready) {
    return <div className="container-x py-20 text-center text-mud">Loading cart…</div>;
  }

  if (completedOrder) {
    return (
      <div className="container-x py-24 text-center">
        <div className="mx-auto flex h-20 w-20 items-center justify-center rounded-full bg-mustard text-4xl">
          ✓
        </div>
        <h1 className="mt-6 text-3xl font-bold">Payment confirmed!</h1>
        <p className="mt-3 text-lg font-semibold text-mud">
          Order number: <span className="font-mono">{completedOrder}</span>
        </p>
        <p className="mt-2 text-sm text-mud/70">Taking you to your order details…</p>
      </div>
    );
  }

  if (lines.length === 0) {
    return (
      <div className="container-x py-24 text-center">
        <p className="text-6xl">🧺</p>
        <h1 className="mt-4 text-3xl font-bold">Your basket is feeling light</h1>
        <p className="mt-2 text-mud">Add a few organic goodies to get started.</p>
        <Link href="/shop" className="btn-primary mt-8">
          Start shopping
        </Link>
      </div>
    );
  }

  return (
    <div className="container-x py-12">
      <h1 className="text-4xl font-bold">Your cart</h1>

      <div className="mt-8 grid gap-8 lg:grid-cols-[1fr_400px]">
        <ul className="space-y-4">
          {lines.map(({ item, qty }) => (
            <li key={item.variantId} className="card flex items-center gap-4 p-4">
              <div className="flex h-20 w-20 flex-none items-center justify-center overflow-hidden rounded-btn bg-mustard-cream text-4xl">
                <MediaThumb
                  src={item.imageUrl}
                  alt={item.productName}
                  fallback={item.emoji}
                  imgClassName="h-full w-full object-cover"
                />
              </div>
              <div className="flex-1">
                <Link href={`/product/${item.productSlug}`} className="font-heading text-lg font-semibold">
                  {item.productName}
                </Link>
                <p className="text-sm text-mud/70">
                  {item.unit} · {formatPaise(item.pricePaise)}
                </p>
                {qty > item.stockQty && (
                  <p className="text-xs font-semibold text-clay">
                    Only {item.stockQty} available
                  </p>
                )}
                {qty > MAX_ORDER_LINE_QTY && (
                  <p className="text-xs font-semibold text-clay">
                    Maximum {MAX_ORDER_LINE_QTY} per item per order
                  </p>
                )}
                <button
                  type="button"
                  disabled={pendingOrder !== null}
                  onClick={() => remove(item.variantId)}
                  className="mt-1 text-xs text-clay underline disabled:cursor-not-allowed disabled:opacity-40 disabled:no-underline"
                >
                  Remove
                </button>
              </div>
              <div className="flex items-center rounded-btn border border-mud/30">
                <button
                  type="button"
                  className="px-3 py-2 disabled:cursor-not-allowed disabled:opacity-40"
                  aria-label="Decrease"
                  disabled={pendingOrder !== null}
                  onClick={() => setQty(item.variantId, qty - 1)}
                >
                  −
                </button>
                <span className="w-6 text-center text-sm font-semibold">{qty}</span>
                <button
                  type="button"
                  className="px-3 py-2 disabled:cursor-not-allowed disabled:opacity-40"
                  aria-label="Increase"
                  disabled={pendingOrder !== null || qty >= Math.min(MAX_ORDER_LINE_QTY, item.stockQty)}
                  onClick={() => setQty(item.variantId, qty + 1)}
                >
                  +
                </button>
              </div>
              <p className="w-24 text-right font-bold text-mud">
                {formatPaise(item.pricePaise * qty)}
              </p>
            </li>
          ))}
        </ul>

        <aside className="card h-fit p-6">
          <h2 className="text-xl font-bold">Order summary</h2>
          <dl className="mt-4 space-y-2 text-sm">
            <div className="flex justify-between">
              <dt>Subtotal</dt>
              <dd>{formatPaise(subtotalPaise)}</dd>
            </div>
            <div className="flex justify-between">
              <dt>Delivery</dt>
              <dd>{deliveryPaise === 0 ? "Free" : formatPaise(deliveryPaise)}</dd>
            </div>
            {deliveryPaise > 0 && (
              <p className="rounded-btn bg-mustard-cream p-2 text-xs text-mud">
                Add {formatPaise(FREE_DELIVERY_PAISE - subtotalPaise)} more for free delivery.
              </p>
            )}
            <div className="flex justify-between border-t border-mud/10 pt-3 text-lg font-bold">
              <dt>Total</dt>
              <dd>{formatPaise(totalPaise)}</dd>
            </div>
          </dl>

          {pendingOrder ? (
            <div className="mt-6 space-y-4 border-t border-mud/10 pt-5 text-sm">
              <div className="space-y-1.5 rounded-btn bg-mustard-cream p-4">
                <p className="text-xs font-semibold uppercase tracking-wide text-mud/70">
                  Step 2 of 2 · Confirm Order
                </p>
                <p className="font-heading text-lg font-bold text-mud-deep">
                  Order {pendingOrder.orderNumber}
                </p>
                <p className="text-mud">
                  Total payable: <span className="font-bold">{formatPaise(pendingOrder.totalPaise)}</span>
                </p>
                <p className="text-xs text-mud/80">
                  Your stock is reserved for 15 minutes
                  {pendingOrder.holdExpiresAt
                    ? ` (until ${new Date(pendingOrder.holdExpiresAt).toLocaleTimeString([], {
                        hour: "2-digit",
                        minute: "2-digit",
                      })})`
                    : ""}
                  . Click below to complete your order.
                </p>
              </div>

              {error && <p className="text-xs font-medium text-clay">{error}</p>}

              <button
                type="button"
                disabled={confirming}
                onClick={confirmPendingOrder}
                className="btn-primary w-full disabled:opacity-60"
              >
                {confirming ? "Confirming order…" : "Confirm & Complete Order"}
              </button>
              <button
                type="button"
                disabled={confirming}
                onClick={() => {
                  setPendingOrder(null);
                  setTurnstileToken("");
                  setError("");
                }}
                className="w-full text-center text-xs font-medium text-mud underline disabled:opacity-40"
              >
                Cancel & edit cart
              </button>
            </div>
          ) : (
            <form onSubmit={placeOrder} className="mt-6 space-y-3 border-t border-mud/10 pt-5 text-sm">
              <div className="flex items-center justify-between">
                <h3 className="font-semibold text-mud-deep">Delivery details</h3>
                {isSignedIn ? (
                  <span className="text-xs font-medium text-leaf">Signed in</span>
                ) : (
                  <Link href="/login?next=/cart" className="text-xs font-semibold text-mud underline">
                    Sign in to save order
                  </Link>
                )}
              </div>

              {savedAddrs.length > 0 && (
                <div className="space-y-2">
                  <div className="flex flex-wrap gap-2">
                    {savedAddrs.map((a) => {
                      const active = !useNewAddress && selectedAddrId === a.id;
                      return (
                        <button
                          key={a.id}
                          type="button"
                          onClick={() => applyAddress(a)}
                          className={`rounded-full px-3 py-1 text-xs font-semibold transition ${
                            active
                              ? "bg-mustard text-mud-deep ring-1 ring-mud"
                              : "bg-mustard-cream text-mud hover:bg-mustard-soft"
                          }`}
                        >
                          {a.label}
                        </button>
                      );
                    })}
                    <button
                      type="button"
                      onClick={() =>
                        useNewAddress && savedAddrs[0] ? applyAddress(savedAddrs[0]) : startNewAddress()
                      }
                      className="rounded-full border border-mud/25 px-3 py-1 text-xs font-semibold text-mud hover:bg-mustard-cream"
                    >
                      {useNewAddress ? "Use saved address" : "+ Add new address"}
                    </button>
                  </div>
                  {!useNewAddress && (
                    <div className="rounded-btn bg-mustard-cream/60 p-3 text-xs text-mud">
                      <p className="font-semibold text-mud-deep">{name} · {phone}</p>
                      <p className="mt-0.5">
                        {line1}{line2 ? `, ${line2}` : ""}, {city}, {state} {postalCode}
                      </p>
                    </div>
                  )}
                </div>
              )}

              {(savedAddrs.length === 0 || useNewAddress) && (
                <>
                  <input
                    required
                    placeholder="Full name"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    className="w-full rounded-btn border border-mud/20 px-3 py-2"
                  />
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="email"
                      required
                      placeholder="Email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      className="rounded-btn border border-mud/20 px-3 py-2"
                    />
                    <input
                      required
                      placeholder="Phone"
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      className="rounded-btn border border-mud/20 px-3 py-2"
                    />
                  </div>
                  <input
                    required
                    placeholder="Address line 1"
                    value={line1}
                    onChange={(e) => setLine1(e.target.value)}
                    className="w-full rounded-btn border border-mud/20 px-3 py-2"
                  />
                  <input
                    placeholder="Apartment / landmark (optional)"
                    value={line2}
                    onChange={(e) => setLine2(e.target.value)}
                    className="w-full rounded-btn border border-mud/20 px-3 py-2"
                  />
                  <div className="grid grid-cols-3 gap-2">
                    <input
                      required
                      placeholder="City"
                      value={city}
                      onChange={(e) => setCity(e.target.value)}
                      className="rounded-btn border border-mud/20 px-3 py-2"
                    />
                    <input
                      required
                      placeholder="State"
                      value={state}
                      onChange={(e) => setState(e.target.value)}
                      className="rounded-btn border border-mud/20 px-3 py-2"
                    />
                    <input
                      required
                      placeholder="PIN code"
                      value={postalCode}
                      onChange={(e) => setPostalCode(e.target.value)}
                      className="rounded-btn border border-mud/20 px-3 py-2"
                    />
                  </div>

                  {isSignedIn && (
                    <label className="flex items-center gap-2 text-xs text-mud">
                      <input
                        type="checkbox"
                        checked={saveAddress}
                        onChange={(e) => setSaveAddress(e.target.checked)}
                      />
                      Save this address to my account
                    </label>
                  )}
                </>
              )}

              {TURNSTILE_SITE_KEY && <div ref={turnstileRef} className="pt-1" />}

              {error && <p className="text-xs font-medium text-clay">{error}</p>}

              <button
                type="submit"
                disabled={submitting}
                className="btn-primary mt-2 w-full disabled:opacity-60"
              >
                {submitting ? "Reserving stock…" : "Place order"}
              </button>
              <p className="text-center text-xs text-mud/70">
                Stock is reserved for 15 minutes while you confirm your order.
              </p>
            </form>
          )}
        </aside>
      </div>
    </div>
  );
}
