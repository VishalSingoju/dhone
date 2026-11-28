"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import MediaThumb from "@/components/MediaThumb";
import { useCart } from "@/components/CartProvider";
import { calcDeliveryPaise, formatPaise, FREE_DELIVERY_PAISE } from "@/lib/cart";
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

export default function CartPage() {
  const { lines, subtotalPaise, ready, setQty, remove, clear } = useCart();
  const router = useRouter();

  const [isSignedIn, setIsSignedIn] = useState(false);
  const [savedAddrs, setSavedAddrs] = useState<SavedAddr[]>([]);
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
  const [error, setError] = useState("");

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
      if (list[0]) applyAddress(list[0]);
    });
  }, []);

  function applyAddress(a: SavedAddr) {
    if (a.recipient_name) setName(a.recipient_name);
    if (a.phone) setPhone(a.phone);
    setLine1(a.line1);
    setLine2(a.line2);
    setCity(a.city);
    setState(a.state);
    setPostalCode(a.postal_code);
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
        }),
      });
      const data = (await res.json()) as {
        orderNumber?: string;
        emailSent?: boolean;
        error?: string;
      };
      if (!res.ok) {
        setError(data.error ?? "Failed to place order.");
        setSubmitting(false);
        return;
      }
      clear();
      const emailState = data.emailSent ? "sent" : "failed";
      router.push(
        `/order-success?order=${encodeURIComponent(data.orderNumber ?? "")}&email=${emailState}`
      );
    } catch {
      setError("Network error while placing order.");
      setSubmitting(false);
    }
  }

  if (!ready) {
    return <div className="container-x py-20 text-center text-mud">Loading cart…</div>;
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
                <button
                  onClick={() => remove(item.variantId)}
                  className="mt-1 text-xs text-clay underline"
                >
                  Remove
                </button>
              </div>
              <div className="flex items-center rounded-btn border border-mud/30">
                <button
                  className="px-3 py-2"
                  aria-label="Decrease"
                  onClick={() => setQty(item.variantId, qty - 1)}
                >
                  −
                </button>
                <span className="w-6 text-center text-sm font-semibold">{qty}</span>
                <button
                  className="px-3 py-2 disabled:opacity-40"
                  aria-label="Increase"
                  disabled={qty >= item.stockQty}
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
              <div className="flex flex-wrap gap-2">
                {savedAddrs.map((a) => (
                  <button
                    key={a.id}
                    type="button"
                    onClick={() => applyAddress(a)}
                    className="rounded-full bg-mustard-cream px-3 py-1 text-xs font-semibold text-mud hover:bg-mustard-soft"
                  >
                    Use {a.label}
                  </button>
                ))}
              </div>
            )}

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

            {error && <p className="text-xs font-medium text-clay">{error}</p>}

            <button
              type="submit"
              disabled={submitting}
              className="btn-primary mt-2 w-full disabled:opacity-60"
            >
              {submitting ? "Placing order…" : "Place order"}
            </button>
            <p className="text-center text-xs text-mud/70">
              Payment integration comes next — order is saved and confirmation email sent.
            </p>
          </form>
        </aside>
      </div>
    </div>
  );
}
