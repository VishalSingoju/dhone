import { revalidatePath } from "next/cache";
import { NextResponse } from "next/server";
import { requireAdminSession } from "@/lib/admin-auth";
import { sendOrderConfirmation } from "@/lib/email";
import { createAdminClient } from "@/lib/supabase/admin";
import { hasAdminConfig } from "@/lib/supabase/config";

const VALID_STATUSES = new Set(["placed", "packed", "shipped", "delivered", "cancelled"]);

export async function PATCH(request: Request) {
  const session = await requireAdminSession();
  if (!session) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  if (!hasAdminConfig()) return NextResponse.json({ error: "Missing service key" }, { status: 503 });

  let body: { orderId?: string; status?: string };
  try {
    body = (await request.json()) as { orderId?: string; status?: string };
  } catch {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }
  if (!body || !body.orderId || !body.status || !VALID_STATUSES.has(body.status)) {
    return NextResponse.json({ error: "Invalid orderId or status" }, { status: 400 });
  }

  const admin = createAdminClient();
  if (body.status === "cancelled") {
    const { error } = await admin.rpc("cancel_order", {
      p_order_id: body.orderId,
      p_actor_id: session.userId,
    });
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });
    revalidatePath("/");
    revalidatePath("/shop");
    return NextResponse.json({ ok: true });
  }

  const { error } = await admin
    .from("orders")
    .update({ status: body.status, updated_at: new Date().toISOString() })
    .eq("id", body.orderId);

  if (error) return NextResponse.json({ error: error.message }, { status: 400 });
  return NextResponse.json({ ok: true });
}

export async function POST(request: Request) {
  const session = await requireAdminSession();
  if (!session) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  let body: { orderId?: string };
  try {
    body = (await request.json()) as { orderId?: string };
  } catch {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }
  if (!body || !body.orderId) {
    return NextResponse.json({ error: "orderId required" }, { status: 400 });
  }

  const res = await sendOrderConfirmation(body.orderId);
  return NextResponse.json(res, { status: res.ok ? 200 : 500 });
}
