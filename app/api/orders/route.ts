import { NextResponse } from "next/server";
import { DELIVERY_FEE_PAISE, FREE_DELIVERY_PAISE } from "@/lib/catalog";
import { sendOrderConfirmation } from "@/lib/email";
import { createAdminClient } from "@/lib/supabase/admin";
import { hasAdminConfig } from "@/lib/supabase/config";
import { createServerSupabase } from "@/lib/supabase/server";

type OrderRequestBody = {
  customerName?: string;
  customerEmail?: string;
  customerPhone?: string;
  address?: {
    line1?: string;
    line2?: string;
    city?: string;
    state?: string;
    postalCode?: string;
  };
  items?: { variantId?: string; qty?: number }[];
  saveAddress?: boolean;
};

export async function POST(request: Request) {
  if (!hasAdminConfig()) {
    return NextResponse.json(
      { error: "Database is not configured yet. Set Supabase env vars first." },
      { status: 503 }
    );
  }

  let body: OrderRequestBody;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }

  const name = body.customerName?.trim() ?? "";
  const email = body.customerEmail?.trim() ?? "";
  const phone = body.customerPhone?.trim() ?? "";
  const addr = body.address ?? {};
  const line1 = addr.line1?.trim() ?? "";
  const city = addr.city?.trim() ?? "";
  const state = addr.state?.trim() ?? "";
  const postalCode = addr.postalCode?.trim() ?? "";

  if (!name || !email.includes("@") || !phone || !line1 || !city || !state || !postalCode) {
    return NextResponse.json(
      { error: "Please fill in your name, email, phone, and full delivery address." },
      { status: 400 }
    );
  }

  const items = Array.isArray(body.items)
    ? body.items
        .filter(
          (i) =>
            typeof i?.variantId === "string" &&
            i.variantId.length > 0 &&
            typeof i?.qty === "number" &&
            Number.isFinite(i.qty) &&
            Math.floor(i.qty) > 0
        )
        .map((i) => ({ variant_id: i.variantId!, qty: Math.floor(i.qty!) }))
    : [];

  if (items.length === 0) {
    return NextResponse.json({ error: "Your cart is empty." }, { status: 400 });
  }

  const serverSupabase = createServerSupabase();
  const userRes = serverSupabase ? await serverSupabase.auth.getUser() : null;
  const userId = userRes?.data.user?.id ?? null;

  const admin = createAdminClient();
  const cleanAddress = {
    line1,
    line2: addr.line2?.trim() ?? "",
    city,
    state,
    postalCode,
  };

  const { data, error } = await admin.rpc("place_order", {
    p_user_id: userId,
    p_email: email,
    p_name: name,
    p_phone: phone,
    p_address: cleanAddress,
    p_items: items,
    p_free_delivery_paise: FREE_DELIVERY_PAISE,
    p_delivery_fee_paise: DELIVERY_FEE_PAISE,
  });

  if (error || !data) {
    return NextResponse.json(
      { error: error?.message ?? "Could not place order" },
      { status: 400 }
    );
  }

  const result = data as {
    order_id: string;
    order_number: string;
    subtotal_paise: number;
    delivery_paise: number;
    total_paise: number;
  };

  if (userId && body.saveAddress) {
    await admin.from("addresses").insert({
      user_id: userId,
      label: "Checkout",
      recipient_name: name,
      phone,
      line1: cleanAddress.line1,
      line2: cleanAddress.line2,
      city: cleanAddress.city,
      state: cleanAddress.state,
      postal_code: cleanAddress.postalCode,
    });
  }

  // Never fail a committed order if the email provider fails.
  const emailResult = await sendOrderConfirmation(result.order_id);

  return NextResponse.json(
    {
      orderId: result.order_id,
      orderNumber: result.order_number,
      subtotalPaise: result.subtotal_paise,
      deliveryPaise: result.delivery_paise,
      totalPaise: result.total_paise,
      emailSent: emailResult.ok,
    },
    { status: 201 }
  );
}
