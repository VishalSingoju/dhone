import { NextResponse } from "next/server";
import { DELIVERY_FEE_PAISE, FREE_DELIVERY_PAISE } from "@/lib/catalog";
import {
  extractClientIp,
  orderRateLimiter,
  validateOrderInput,
  verifyTurnstileToken,
} from "@/lib/orders";
import { createAdminClient } from "@/lib/supabase/admin";
import { hasAdminConfig } from "@/lib/supabase/config";
import { createServerSupabase } from "@/lib/supabase/server";

export async function POST(request: Request) {
  if (!hasAdminConfig()) {
    return NextResponse.json(
      { error: "Database is not configured yet. Set Supabase env vars first." },
      { status: 503 }
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }

  const parsed = validateOrderInput(rawBody);
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: 400 });
  }

  const valid = parsed.value;
  const ip = extractClientIp(request.headers);

  const turnstileToken =
    typeof rawBody === "object" && rawBody !== null
      ? (rawBody as { turnstileToken?: unknown }).turnstileToken
      : undefined;
  const turnstile = await verifyTurnstileToken({
    token: turnstileToken,
    secretKey: process.env.TURNSTILE_SECRET_KEY,
    remoteIp: ip,
  });
  if (!turnstile.ok) {
    return NextResponse.json(
      { error: turnstile.error },
      { status: turnstile.status }
    );
  }

  const limit = orderRateLimiter.check(ip, valid.customerEmail);
  if (!limit.allowed) {
    return NextResponse.json(
      { error: limit.reason ?? "Too many checkout attempts. Please try again shortly." },
      {
        status: 429,
        headers: { "Retry-After": String(limit.retryAfterSeconds) },
      }
    );
  }

  const serverSupabase = createServerSupabase();
  const userRes = serverSupabase ? await serverSupabase.auth.getUser() : null;
  const userId = userRes?.data.user?.id ?? null;

  const admin = createAdminClient();
  const { data, error } = await admin.rpc("place_order", {
    p_user_id: userId,
    p_email: valid.customerEmail,
    p_name: valid.customerName,
    p_phone: valid.customerPhone,
    p_address: valid.address,
    p_items: valid.items,
    p_free_delivery_paise: FREE_DELIVERY_PAISE,
    p_delivery_fee_paise: DELIVERY_FEE_PAISE,
    p_client_ip: ip,
  });

  if (error || !data) {
    const message = error?.message ?? "Could not place order";
    if (message.includes("TOO_MANY_HOLDS:")) {
      return NextResponse.json(
        { error: message.replace(/^.*TOO_MANY_HOLDS:\s*/, "") },
        { status: 429 }
      );
    }
    return NextResponse.json({ error: message }, { status: 400 });
  }

  const result = data as {
    order_id: string;
    order_number: string;
    status: string;
    hold_expires_at: string;
    subtotal_paise: number;
    delivery_paise: number;
    total_paise: number;
  };

  if (userId && valid.saveAddress) {
    const norm = (s: string) => s.trim().toLowerCase();
    const { data: existingAddrs } = await admin
      .from("addresses")
      .select("line1, line2, city, state, postal_code")
      .eq("user_id", userId);
    const alreadySaved = (existingAddrs ?? []).some(
      (a) =>
        norm(a.line1) === norm(valid.address.line1) &&
        norm(a.line2 ?? "") === norm(valid.address.line2) &&
        norm(a.city) === norm(valid.address.city) &&
        norm(a.state) === norm(valid.address.state) &&
        norm(a.postal_code) === norm(valid.address.postalCode)
    );
    if (!alreadySaved) {
      await admin.from("addresses").insert({
        user_id: userId,
        label: existingAddrs && existingAddrs.length > 0 ? "Additional" : "Home",
        recipient_name: valid.customerName,
        phone: valid.customerPhone,
        line1: valid.address.line1,
        line2: valid.address.line2,
        city: valid.address.city,
        state: valid.address.state,
        postal_code: valid.address.postalCode,
      });
    }
  }

  return NextResponse.json(
    {
      ok: true,
      orderId: result.order_id,
      orderNumber: result.order_number,
      status: result.status ?? "pending_payment",
      holdExpiresAt: result.hold_expires_at,
      subtotalPaise: result.subtotal_paise,
      deliveryPaise: result.delivery_paise,
      totalPaise: result.total_paise,
    },
    { status: 201 }
  );
}
