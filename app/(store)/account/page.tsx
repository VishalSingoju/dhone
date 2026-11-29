import { redirect } from "next/navigation";
import { createServerSupabase, getSessionUser } from "@/lib/supabase/server";
import AccountClient, { type AccountAddress, type AccountOrder } from "./AccountClient";

export const dynamic = "force-dynamic";
export const metadata = { title: "My Account | Dhone" };

export default async function AccountPage() {
  const { user, profile } = await getSessionUser();
  if (!user) redirect("/login?next=/account");
  if (!profile?.phone?.trim()) redirect("/login?completePhone=1&next=/account");

  const supabase = createServerSupabase();
  if (!supabase) redirect("/login");

  const [
    { data: addresses, error: addrError },
    { data: orders, error: ordersError },
  ] = await Promise.all([
    supabase
      .from("addresses")
      .select("id, label, recipient_name, phone, line1, line2, city, state, postal_code")
      .eq("user_id", user.id)
      .order("created_at", { ascending: false }),
    supabase
      .from("orders")
      .select(
        "id, order_number, status, subtotal_paise, delivery_paise, total_paise, created_at, order_items(id, product_name, unit, price_paise, qty)"
      )
      .eq("user_id", user.id)
      .order("created_at", { ascending: false }),
  ]);

  const loadError = ordersError?.message || addrError?.message || "";

  return (
    <AccountClient
      userId={user.id}
      initialProfile={
        profile ?? {
          id: user.id,
          email: user.email ?? "",
          full_name: "",
          phone: "",
          role: "customer",
        }
      }
      initialAddresses={(addresses ?? []) as AccountAddress[]}
      initialOrders={(orders ?? []) as unknown as AccountOrder[]}
      loadError={loadError}
    />
  );
}
