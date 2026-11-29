import { requireAdminSession } from "@/lib/admin-auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { hasAdminConfig } from "@/lib/supabase/config";
import AdminsClient, { type AdminSummary } from "./AdminsClient";

export const dynamic = "force-dynamic";

export default async function AdminUsersPage() {
  const session = await requireAdminSession();
  if (!session) return null;
  if (!hasAdminConfig()) {
    return <p className="text-clay">Service role key is not configured.</p>;
  }

  const admin = createAdminClient();
  const { data, error } = await admin
    .from("profiles")
    .select("id, email, full_name, created_at")
    .eq("role", "admin")
    .order("created_at", { ascending: true });

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold">Admin accounts</h2>
        <p className="mt-1 text-sm text-mud">
          Create or remove administrators who can access this dashboard.
        </p>
      </div>
      {error && <p className="text-sm text-clay">{error.message}</p>}
      <AdminsClient
        initialAdmins={(data ?? []) as AdminSummary[]}
        currentUserId={session.userId}
      />
    </div>
  );
}
