import { NextResponse } from "next/server";
import type { CartLine } from "@/lib/cart";
import { hasSupabaseConfig } from "@/lib/supabase/config";
import { createServerSupabase } from "@/lib/supabase/server";

export async function GET() {
  if (!hasSupabaseConfig()) return NextResponse.json({ lines: [] });
  const supabase = createServerSupabase();
  if (!supabase) return NextResponse.json({ lines: [] });

  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ lines: [] });

  const { data: cart } = await supabase
    .from("carts")
    .select("id")
    .eq("user_id", user.id)
    .maybeSingle();

  if (!cart) return NextResponse.json({ lines: [] });

  const { data: rows } = await supabase
    .from("cart_items")
    .select("variant_id, qty")
    .eq("cart_id", cart.id);

  const lines: CartLine[] = (rows ?? []).map((r) => ({
    variantId: r.variant_id,
    qty: r.qty,
  }));
  return NextResponse.json({ lines });
}

export async function PUT(request: Request) {
  if (!hasSupabaseConfig()) return NextResponse.json({ ok: true });
  const supabase = createServerSupabase();
  if (!supabase) return NextResponse.json({ ok: true });

  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: { lines?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const lines = Array.isArray(body.lines)
    ? body.lines.filter(
        (l): l is CartLine =>
          typeof l === "object" &&
          l !== null &&
          typeof (l as CartLine).variantId === "string" &&
          typeof (l as CartLine).qty === "number" &&
          Number.isFinite((l as CartLine).qty) &&
          Math.floor((l as CartLine).qty) > 0
      )
    : [];

  const { data: cart, error: cartErr } = await supabase
    .from("carts")
    .upsert({ user_id: user.id, updated_at: new Date().toISOString() }, { onConflict: "user_id" })
    .select("id")
    .single();

  if (cartErr || !cart) {
    return NextResponse.json({ error: cartErr?.message ?? "Cart error" }, { status: 500 });
  }

  await supabase.from("cart_items").delete().eq("cart_id", cart.id);

  if (lines.length > 0) {
    const { error: insertErr } = await supabase.from("cart_items").insert(
      lines.map((l) => ({
        cart_id: cart.id,
        variant_id: l.variantId,
        qty: Math.floor(l.qty),
      }))
    );
    if (insertErr) {
      return NextResponse.json({ error: insertErr.message }, { status: 500 });
    }
  }

  return NextResponse.json({ ok: true });
}
