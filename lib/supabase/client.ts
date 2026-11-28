"use client";

import { createBrowserClient } from "@supabase/ssr";
import { hasSupabaseConfig } from "./config";

let cached: ReturnType<typeof createBrowserClient> | null = null;

export function createClient() {
  if (!hasSupabaseConfig()) return null;
  if (!cached) {
    cached = createBrowserClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
    );
  }
  return cached;
}
