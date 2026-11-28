import { createClient } from "@supabase/supabase-js";
import { requireEnv } from "./config";

/** Server-only Supabase client using the Service Role key (bypasses RLS). */
export function createAdminClient() {
  return createClient(
    requireEnv("NEXT_PUBLIC_SUPABASE_URL"),
    requireEnv("SUPABASE_SERVICE_ROLE_KEY"),
    {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
      },
    }
  );
}
