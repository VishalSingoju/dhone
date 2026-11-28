import Link from "next/link";
import { formatPaise } from "@/lib/catalog";
import { createAdminClient } from "@/lib/supabase/admin";
import { hasAdminConfig } from "@/lib/supabase/config";

export const dynamic = "force-dynamic";

export default async function AdminOverviewPage() {
  if (!hasAdminConfig()) {
    return (
      <p className="card p-6 text-sm text-clay">
        SUPABASE_SERVICE_ROLE_KEY is missing in your environment variables.
      </p>
    );
  }

  const admin = createAdminClient();
  const [{ data: orders }, { data: variants }] = await Promise.all([
    admin
      .from("orders")
      .select("id, order_number, customer_name, status, total_paise, created_at")
      .order("created_at", { ascending: false })
      .limit(50),
    admin
      .from("product_variants")
      .select("id, sku, unit, stock_qty, low_stock_at, is_active, products(name, status)")
      .order("stock_qty", { ascending: true }),
  ]);

  const orderList = orders ?? [];
  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);

  const todaysOrders = orderList.filter((o) => new Date(o.created_at) >= todayStart);
  const todaysRevenuePaise = todaysOrders
    .filter((o) => o.status !== "cancelled")
    .reduce((sum, o) => sum + o.total_paise, 0);

  const pendingOrders = orderList.filter((o) => o.status === "placed" || o.status === "packed");
  const lowStock = (variants ?? []).filter((v) => {
    const prod = v.products as unknown as { name: string; status: string } | null;
    return v.is_active && prod?.status === "active" && v.stock_qty <= v.low_stock_at;
  });

  return (
    <div className="space-y-8">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="card p-5">
          <p className="text-xs uppercase text-mud/70">Today&apos;s orders</p>
          <p className="mt-2 text-3xl font-bold">{todaysOrders.length}</p>
        </div>
        <div className="card p-5">
          <p className="text-xs uppercase text-mud/70">Today&apos;s revenue</p>
          <p className="mt-2 text-3xl font-bold">{formatPaise(todaysRevenuePaise)}</p>
        </div>
        <div className="card p-5">
          <p className="text-xs uppercase text-mud/70">To pack / ship</p>
          <p className="mt-2 text-3xl font-bold">{pendingOrders.length}</p>
        </div>
        <div className="card p-5">
          <p className="text-xs uppercase text-mud/70">Low-stock variants</p>
          <p className="mt-2 text-3xl font-bold text-clay">{lowStock.length}</p>
        </div>
      </div>

      <div className="grid gap-8 lg:grid-cols-2">
        <section className="card p-6">
          <div className="flex items-center justify-between">
            <h2 className="text-xl font-bold">Low stock alerts</h2>
            <Link href="/admin/products" className="text-sm font-semibold text-mud underline">
              Manage stock
            </Link>
          </div>
          {lowStock.length === 0 ? (
            <p className="mt-4 text-sm text-mud">All active variants are above alert thresholds.</p>
          ) : (
            <ul className="mt-4 divide-y divide-mud/10 text-sm">
              {lowStock.map((v) => {
                const prod = v.products as unknown as { name: string } | null;
                return (
                  <li key={v.id} className="flex items-center justify-between py-2.5">
                    <span>
                      <strong>{prod?.name}</strong> ({v.unit}) · <span className="text-xs text-mud/70">{v.sku}</span>
                    </span>
                    <span className="font-bold text-clay">{v.stock_qty} left</span>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <section className="card p-6">
          <div className="flex items-center justify-between">
            <h2 className="text-xl font-bold">Recent orders</h2>
            <Link href="/admin/orders" className="text-sm font-semibold text-mud underline">
              View all
            </Link>
          </div>
          {orderList.length === 0 ? (
            <p className="mt-4 text-sm text-mud">No orders yet.</p>
          ) : (
            <ul className="mt-4 divide-y divide-mud/10 text-sm">
              {orderList.slice(0, 6).map((o) => (
                <li key={o.id} className="flex items-center justify-between py-2.5">
                  <div>
                    <span className="font-semibold">{o.order_number}</span>
                    <span className="ml-2 text-mud/70">{o.customer_name}</span>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="badge uppercase">{o.status}</span>
                    <span className="font-bold">{formatPaise(o.total_paise)}</span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
