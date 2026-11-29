"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { formatPaise } from "@/lib/cart";

export type AdminOrderRow = {
  id: string;
  order_number: string;
  customer_name: string;
  customer_email: string;
  customer_phone: string;
  shipping_address: {
    line1?: string;
    line2?: string;
    city?: string;
    state?: string;
    postalCode?: string;
  };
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
  email_logs: {
    id: string;
    status: string;
    error: string | null;
    created_at: string;
  }[];
};

const STATUSES = ["all", "pending_payment", "placed", "packed", "shipped", "delivered", "cancelled"];

export default function AdminOrdersClient({
  initialOrders,
}: {
  initialOrders: AdminOrderRow[];
}) {
  const router = useRouter();
  const [filter, setFilter] = useState("all");
  const [msg, setMsg] = useState("");

  const list = initialOrders.filter((o) => filter === "all" || o.status === filter);

  async function updateStatus(orderId: string, status: string) {
    setMsg("");
    try {
      const res = await fetch("/api/admin/orders", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orderId, status }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setMsg(data.error ?? "Status update failed");
        router.refresh();
        return;
      }
      setMsg(`Updated order status to ${status}.`);
      router.refresh();
    } catch {
      setMsg("Network error while updating order status.");
      router.refresh();
    }
  }

  async function resendEmail(orderId: string) {
    setMsg("");
    try {
      const res = await fetch("/api/admin/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orderId }),
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      setMsg(data.ok ? "Confirmation email resent." : `Email failed: ${data.error ?? "unknown"}`);
      router.refresh();
    } catch {
      setMsg("Network error while resending email.");
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap gap-2">
        {STATUSES.map((s) => (
          <button
            key={s}
            onClick={() => setFilter(s)}
            className={`rounded-full px-4 py-1.5 text-xs font-semibold uppercase ${
              filter === s ? "bg-mustard text-mud-deep" : "bg-mustard-cream text-mud"
            }`}
          >
            {s}
          </button>
        ))}
      </div>

      {msg && <p className="rounded-btn bg-mustard-cream px-4 py-2 text-sm font-medium text-mud">{msg}</p>}

      {list.length === 0 ? (
        <div className="card p-8 text-center text-sm text-mud">No orders match this filter.</div>
      ) : (
        <ul className="space-y-4">
          {list.map((o) => {
            const lastEmail = o.email_logs?.[o.email_logs.length - 1];
            const addr = o.shipping_address ?? {};
            return (
              <li key={o.id} className="card p-5 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-mud/10 pb-3">
                  <div>
                    <span className="font-heading text-lg font-bold">{o.order_number}</span>
                    <span className="ml-3 text-mud">
                      {o.customer_name} · {o.customer_email} · {o.customer_phone}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      value={o.status}
                      onChange={(e) => updateStatus(o.id, e.target.value)}
                      className="rounded-btn border border-mud/20 bg-white px-3 py-1.5 text-xs font-semibold uppercase"
                    >
                      {STATUSES.filter((s) => s !== "all").map((s) => (
                        <option key={s} value={s} disabled={s === "pending_payment"}>
                          {s}
                        </option>
                      ))}
                    </select>
                    <button
                      onClick={() => resendEmail(o.id)}
                      className="rounded-btn bg-mustard-cream px-3 py-1.5 text-xs font-semibold text-mud hover:bg-mustard"
                    >
                      Resend email
                    </button>
                  </div>
                </div>

                <div className="mt-3 grid gap-4 md:grid-cols-2">
                  <ul className="space-y-1">
                    {o.order_items.map((it) => (
                      <li key={it.id} className="flex justify-between">
                        <span>{it.product_name} ({it.unit}) × {it.qty}</span>
                        <span className="font-semibold">{formatPaise(it.price_paise * it.qty)}</span>
                      </li>
                    ))}
                    <li className="flex justify-between border-t border-mud/10 pt-1 font-bold">
                      <span>Total (incl. {formatPaise(o.delivery_paise)} delivery)</span>
                      <span>{formatPaise(o.total_paise)}</span>
                    </li>
                  </ul>
                  <div className="text-xs text-mud">
                    <p className="font-semibold text-mud-deep">Ship to</p>
                    <p>
                      {[addr.line1, addr.line2, addr.city, addr.state, addr.postalCode]
                        .filter(Boolean)
                        .join(", ")}
                    </p>
                    <p className="mt-2">
                      Email log:{" "}
                      {lastEmail
                        ? `${lastEmail.status}${lastEmail.error ? ` (${lastEmail.error})` : ""}`
                        : "none"}
                    </p>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
