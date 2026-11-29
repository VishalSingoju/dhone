import { NextResponse } from "next/server";
import { sendOrderConfirmation } from "@/lib/email";
import { createAdminClient } from "@/lib/supabase/admin";
import { hasAdminConfig } from "@/lib/supabase/config";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(request: Request) {
  if (!hasAdminConfig()) {
    return NextResponse.json(
      { error: "Database is not configured yet. Set Supabase env vars first." },
      { status: 503 }
    );
  }

  let body: { orderId?: unknown; orderNumber?: unknown };
  try {
    body = (await request.json()) as { orderId?: unknown; orderNumber?: unknown };
  } catch {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }

  const orderId = typeof body?.orderId === "string" ? body.orderId.trim() : "";
  const orderNumber = typeof body?.orderNumber === "string" ? body.orderNumber.trim() : "";

  if (!UUID_RE.test(orderId) || !orderNumber) {
    return NextResponse.json(
      { error: "Valid orderId and orderNumber are required." },
      { status: 400 }
    );
  }

  const admin = createAdminClient();
  const { data, error } = await admin.rpc("confirm_order", {
    p_order_id: orderId,
    p_order_number: orderNumber,
  });

  if (error || !data) {
    return NextResponse.json(
      { error: error?.message ?? "Could not confirm order." },
      { status: 400 }
    );
  }

  const result = data as {
    ok?: boolean;
    code?: number;
    error?: string;
    order_id?: string;
    order_number?: string;
    status?: string;
  };

  if (!result.ok || !result.order_id) {
    return NextResponse.json(
      { error: result.error ?? "Could not confirm order." },
      { status: result.code ?? 400 }
    );
  }

  // Never fail a confirmed order if the email provider fails.
  const emailResult = await sendOrderConfirmation(result.order_id);

  return NextResponse.json(
    {
      ok: true,
      orderId: result.order_id,
      orderNumber: result.order_number ?? orderNumber,
      status: result.status ?? "placed",
      emailSent: emailResult.ok,
      emailError: emailResult.error,
    },
    { status: 200 }
  );
}
