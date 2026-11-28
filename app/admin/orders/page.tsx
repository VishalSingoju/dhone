import { createAdminClient } from "@/lib/supabase/admin";
import { hasAdminConfig } from "@/lib/supabase/config";
import AdminOrdersClient, { type AdminOrderRow } from "./AdminOrdersClient";

export const dynamic = "force-dynamic";

export default async function AdminOrdersPage() {
  if (!hasAdminConfig()) {
    return (
      <p className="card p-6 text-sm text-clay">
        SUPABASE_SERVICE_ROLE_KEY is missing in your environment variables.
      </p>
    );
  }

  const admin = createAdminClient();
  const { data } = await admin
    .from("orders")
    .select(
      "id, order_number, customer_name, customer_email, customer_phone, shipping_address, status, subtotal_paise, delivery_paise, total_paise, created_at, order_items(id, product_name, unit, price_paise, qty), email_logs(id, status, error, created_at)"
    )
    .order("created_at", { ascending: false })
    .limit(100);

  return <AdminOrdersClient initialOrders={(data ?? []) as unknown as AdminOrderRow[]} />;
}
