"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { formatPaise } from "@/lib/cart";
import { validatePhone } from "@/lib/phone";
import { createClient } from "@/lib/supabase/client";
import type { UserProfile } from "@/lib/supabase/server";

export type AccountAddress = {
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

export type AccountOrder = {
  id: string;
  order_number: string;
  status: string;
  subtotal_paise: number;
  delivery_paise: number;
  total_paise: number;
  created_at: string;
  order_items: {
    id: string;
    product_name: string;
    unit: string;
    price_paise: number;
    qty: number;
  }[];
};

export default function AccountClient({
  userId,
  initialProfile,
  initialAddresses,
  initialOrders,
  loadError = "",
}: {
  userId: string;
  initialProfile: UserProfile;
  initialAddresses: AccountAddress[];
  initialOrders: AccountOrder[];
  loadError?: string;
}) {
  const router = useRouter();
  const [fullName, setFullName] = useState(initialProfile.full_name);
  const [phone, setPhone] = useState(initialProfile.phone);
  const [profileMsg, setProfileMsg] = useState("");
  const [addresses, setAddresses] = useState(initialAddresses);
  const [showAddAddress, setShowAddAddress] = useState(initialAddresses.length === 0);
  const [addrForm, setAddrForm] = useState({
    label: "Home",
    recipient_name: initialProfile.full_name,
    phone: initialProfile.phone,
    line1: "",
    line2: "",
    city: "",
    state: "",
    postal_code: "",
  });

  async function saveProfile(e: React.FormEvent) {
    e.preventDefault();
    setProfileMsg("");
    const phoneCheck = validatePhone(phone);
    if (!phoneCheck.ok) {
      setProfileMsg(phoneCheck.error);
      return;
    }
    const supabase = createClient();
    if (!supabase) return;
    const { error } = await supabase
      .from("profiles")
      .update({ full_name: fullName.trim(), phone: phoneCheck.value })
      .eq("id", userId);
    if (!error) setPhone(phoneCheck.value);
    setProfileMsg(error ? error.message : "Saved.");
  }

  async function addAddress(e: React.FormEvent) {
    e.preventDefault();
    const phoneCheck = validatePhone(addrForm.phone);
    if (!phoneCheck.ok) {
      setProfileMsg(phoneCheck.error);
      return;
    }
    const supabase = createClient();
    if (!supabase) return;
    const { data, error } = await supabase
      .from("addresses")
      .insert({ ...addrForm, phone: phoneCheck.value, user_id: userId })
      .select("id, label, recipient_name, phone, line1, line2, city, state, postal_code")
      .single();
    if (error) {
      setProfileMsg(error.message);
      return;
    }
    if (data) {
      setAddresses((prev) => [data as AccountAddress, ...prev]);
      setShowAddAddress(false);
      setAddrForm({
        label: "Home",
        recipient_name: fullName,
        phone,
        line1: "",
        line2: "",
        city: "",
        state: "",
        postal_code: "",
      });
    }
  }

  async function deleteAddress(id: string) {
    const supabase = createClient();
    if (!supabase) return;
    const { error } = await supabase.from("addresses").delete().eq("id", id);
    if (!error) {
      setAddresses((prev) => {
        const next = prev.filter((a) => a.id !== id);
        if (next.length === 0) setShowAddAddress(true);
        return next;
      });
    }
  }

  async function signOut() {
    const supabase = createClient();
    await supabase?.auth.signOut();
    router.push("/");
    router.refresh();
  }

  return (
    <div className="container-x py-12">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-4xl font-bold">My account</h1>
          <p className="mt-1 text-sm text-mud">{initialProfile.email}</p>
        </div>
        <div className="flex items-center gap-3">
          <button onClick={signOut} className="btn-secondary">
            Sign out
          </button>
        </div>
      </div>

      <div className="mt-10 grid gap-8 lg:grid-cols-3">
        <section className="card p-6">
          <h2 className="text-xl font-bold">Profile</h2>
          <form onSubmit={saveProfile} className="mt-4 space-y-3 text-sm">
            <input
              placeholder="Full name"
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              className="w-full rounded-btn border border-mud/20 px-3 py-2"
            />
            <input
              placeholder="Phone"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              className="w-full rounded-btn border border-mud/20 px-3 py-2"
            />
            <button type="submit" className="btn-primary w-full">
              Save profile
            </button>
            {profileMsg && <p className="text-xs text-mud">{profileMsg}</p>}
          </form>

          <div className="mt-8 flex items-center justify-between gap-2">
            <h2 className="text-xl font-bold">Saved addresses</h2>
            {addresses.length > 0 && (
              <button
                type="button"
                onClick={() => setShowAddAddress((v) => !v)}
                className="text-xs font-semibold text-mud underline"
              >
                {showAddAddress ? "Cancel" : "+ Add new address"}
              </button>
            )}
          </div>
          {addresses.length === 0 ? (
            <p className="mt-2 text-xs text-mud/70">Save your delivery address once for faster checkout.</p>
          ) : (
            <ul className="mt-3 space-y-3 text-sm">
              {addresses.map((a) => (
                <li key={a.id} className="rounded-btn bg-mustard-cream/60 p-3">
                  <div className="flex justify-between font-semibold">
                    <span>{a.label} · {a.recipient_name}</span>
                    <button
                      onClick={() => deleteAddress(a.id)}
                      className="text-xs text-clay underline"
                    >
                      Remove
                    </button>
                  </div>
                  <p className="text-mud">
                    {a.line1}{a.line2 ? `, ${a.line2}` : ""}, {a.city}, {a.state} {a.postal_code}
                  </p>
                  <p className="text-xs text-mud/70">{a.phone}</p>
                </li>
              ))}
            </ul>
          )}

          {showAddAddress && (
            <form onSubmit={addAddress} className="mt-4 space-y-2 text-sm">
              <p className="font-semibold text-mud">Add new address</p>
              <div className="grid grid-cols-2 gap-2">
                <input
                  required
                  placeholder="Label (Home)"
                  value={addrForm.label}
                  onChange={(e) => setAddrForm({ ...addrForm, label: e.target.value })}
                  className="rounded-btn border border-mud/20 px-3 py-2"
                />
                <input
                  required
                  placeholder="Recipient"
                  value={addrForm.recipient_name}
                  onChange={(e) => setAddrForm({ ...addrForm, recipient_name: e.target.value })}
                  className="rounded-btn border border-mud/20 px-3 py-2"
                />
              </div>
              <input
                required
                placeholder="Phone"
                value={addrForm.phone}
                onChange={(e) => setAddrForm({ ...addrForm, phone: e.target.value })}
                className="w-full rounded-btn border border-mud/20 px-3 py-2"
              />
              <input
                required
                placeholder="Address line 1"
                value={addrForm.line1}
                onChange={(e) => setAddrForm({ ...addrForm, line1: e.target.value })}
                className="w-full rounded-btn border border-mud/20 px-3 py-2"
              />
              <div className="grid grid-cols-3 gap-2">
                <input
                  required
                  placeholder="City"
                  value={addrForm.city}
                  onChange={(e) => setAddrForm({ ...addrForm, city: e.target.value })}
                  className="rounded-btn border border-mud/20 px-3 py-2"
                />
                <input
                  required
                  placeholder="State"
                  value={addrForm.state}
                  onChange={(e) => setAddrForm({ ...addrForm, state: e.target.value })}
                  className="rounded-btn border border-mud/20 px-3 py-2"
                />
                <input
                  required
                  placeholder="PIN"
                  value={addrForm.postal_code}
                  onChange={(e) => setAddrForm({ ...addrForm, postal_code: e.target.value })}
                  className="rounded-btn border border-mud/20 px-3 py-2"
                />
              </div>
              <button type="submit" className="btn-secondary w-full">
                Save address
              </button>
            </form>
          )}
        </section>

        <section className="lg:col-span-2">
          <h2 className="text-2xl font-bold">Order history</h2>
          {loadError && (
            <p className="mt-3 rounded-btn bg-mustard-cream p-3 text-sm text-clay">
              Could not load account data: {loadError}
            </p>
          )}
          {initialOrders.length === 0 ? (
            <div className="card mt-4 p-8 text-center text-mud">
              <p>
                No orders linked to this account yet.{" "}
                <Link href="/shop" className="underline">
                  Browse the shop
                </Link>
              </p>
              <p className="mt-2 text-xs text-mud/70">
                Orders placed as a guest before signing in are not automatically attached to your account.
              </p>
            </div>
          ) : (
            <ul className="mt-4 space-y-4">
              {initialOrders.map((o) => (
                <li key={o.id} className="card p-5">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-mud/10 pb-3">
                    <div>
                      <span className="font-heading text-lg font-bold">{o.order_number}</span>
                      <span className="ml-3 text-xs text-mud/70">
                        {new Date(o.created_at).toLocaleDateString()}
                      </span>
                    </div>
                    <div className="flex items-center gap-3">
                      <span className="badge uppercase">{o.status}</span>
                      <span className="font-bold text-mud">{formatPaise(o.total_paise)}</span>
                    </div>
                  </div>
                  <ul className="mt-3 space-y-1 text-sm text-mud-deep">
                    {o.order_items.map((it) => (
                      <li key={it.id} className="flex justify-between">
                        <span>{it.product_name} ({it.unit}) × {it.qty}</span>
                        <span>{formatPaise(it.price_paise * it.qty)}</span>
                      </li>
                    ))}
                  </ul>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
