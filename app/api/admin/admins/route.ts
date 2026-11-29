import { revalidatePath } from "next/cache";
import { NextResponse } from "next/server";
import { requireAdminSession } from "@/lib/admin-auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { hasAdminConfig } from "@/lib/supabase/config";

const EMAIL_RE = /^[^\s@.]+(?:\.[^\s@.]+)*@[^\s@.]+(?:\.[^\s@.]+)+$/;

export async function GET() {
  const session = await requireAdminSession();
  if (!session) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  if (!hasAdminConfig()) return NextResponse.json({ error: "Missing service key" }, { status: 503 });

  const admin = createAdminClient();
  const { data, error } = await admin
    .from("profiles")
    .select("id, email, full_name, created_at")
    .eq("role", "admin")
    .order("created_at", { ascending: true });

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ admins: data ?? [] });
}

export async function POST(request: Request) {
  const session = await requireAdminSession();
  if (!session) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  if (!hasAdminConfig()) return NextResponse.json({ error: "Missing service key" }, { status: 503 });

  const body = (await request.json().catch(() => ({}))) as {
    email?: unknown;
    password?: unknown;
    full_name?: unknown;
    fullName?: unknown;
  };

  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = typeof body.password === "string" ? body.password : "";
  const rawName = typeof body.full_name === "string" ? body.full_name : body.fullName;
  const fullName = typeof rawName === "string" ? rawName.trim() : "";

  if (!EMAIL_RE.test(email)) {
    return NextResponse.json({ error: "Enter a valid email address." }, { status: 400 });
  }
  if (password.length < 8) {
    return NextResponse.json(
      { error: "Password must be at least 8 characters." },
      { status: 400 }
    );
  }

  const admin = createAdminClient();

  const { data: existingProfile } = await admin
    .from("profiles")
    .select("id")
    .ilike("email", email)
    .maybeSingle();

  if (existingProfile) {
    return NextResponse.json(
      { error: "An account with this email already exists." },
      { status: 409 }
    );
  }

  const { data: created, error: createErr } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { full_name: fullName },
  });

  if (createErr || !created.user) {
    const msg = createErr?.message ?? "Could not create admin user.";
    const status = /already|registered|exists/i.test(msg) ? 409 : 400;
    return NextResponse.json({ error: msg }, { status });
  }

  const { error: upsertErr } = await admin
    .from("profiles")
    .upsert(
      {
        id: created.user.id,
        email,
        full_name: fullName,
        role: "admin",
      },
      { onConflict: "id" }
    );

  if (upsertErr) {
    await admin.auth.admin.deleteUser(created.user.id);
    return NextResponse.json({ error: upsertErr.message }, { status: 500 });
  }

  revalidatePath("/admin/admins");
  return NextResponse.json(
    {
      admin: {
        id: created.user.id,
        email,
        full_name: fullName,
        created_at: created.user.created_at,
      },
    },
    { status: 201 }
  );
}

export async function DELETE(request: Request) {
  const session = await requireAdminSession();
  if (!session) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  if (!hasAdminConfig()) return NextResponse.json({ error: "Missing service key" }, { status: 503 });

  const urlId = new URL(request.url).searchParams.get("id");
  const body = (await request.json().catch(() => ({}))) as {
    id?: unknown;
    adminId?: unknown;
  };
  const rawId = urlId ?? body.id ?? body.adminId;
  const targetId = typeof rawId === "string" ? rawId.trim() : "";

  if (!targetId) {
    return NextResponse.json({ error: "Admin id is required." }, { status: 400 });
  }
  if (targetId === session.userId) {
    return NextResponse.json(
      { error: "You cannot delete your own admin account." },
      { status: 400 }
    );
  }

  const admin = createAdminClient();
  const { data: target, error: lookupErr } = await admin
    .from("profiles")
    .select("id, role")
    .eq("id", targetId)
    .maybeSingle();

  if (lookupErr) return NextResponse.json({ error: lookupErr.message }, { status: 500 });
  if (!target) return NextResponse.json({ error: "Admin account not found." }, { status: 404 });
  if (target.role !== "admin") {
    return NextResponse.json({ error: "Target user is not an admin." }, { status: 400 });
  }

  const { error: deleteErr } = await admin.auth.admin.deleteUser(targetId);
  if (deleteErr) return NextResponse.json({ error: deleteErr.message }, { status: 400 });

  revalidatePath("/admin/admins");
  return NextResponse.json({ ok: true });
}
