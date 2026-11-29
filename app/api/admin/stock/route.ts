import { revalidatePath } from "next/cache";
import { NextResponse } from "next/server";
import { requireAdminSession } from "@/lib/admin-auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { hasAdminConfig } from "@/lib/supabase/config";

export async function POST(request: Request) {
  const session = await requireAdminSession();
  if (!session) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  if (!hasAdminConfig()) return NextResponse.json({ error: "Missing service key" }, { status: 503 });

  let body: {
    variantId?: string;
    delta?: number;
    reason?: "restock" | "adjustment";
    note?: string;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }

  if (!body || !body.variantId || typeof body.delta !== "number" || !Number.isFinite(body.delta) || Math.trunc(body.delta) === 0) {
    return NextResponse.json({ error: "Valid variantId and non-zero delta required." }, { status: 400 });
  }

  const admin = createAdminClient();
  const { data: newQty, error } = await admin.rpc("adjust_variant_stock", {
    p_variant_id: body.variantId,
    p_delta: Math.trunc(body.delta),
    p_reason: body.reason === "restock" ? "restock" : "adjustment",
    p_note: body.note?.trim() ?? "",
    p_actor_id: session.userId,
  });

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 400 });
  }

  revalidatePath("/");
  revalidatePath("/shop");
  return NextResponse.json({ stockQty: newQty });
}
