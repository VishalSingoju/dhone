"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { content } from "@/lib/content";
import { createClient } from "@/lib/supabase/client";

export default function AdminLoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    const supabase = createClient();
    if (!supabase) {
      setError("Authentication service is unavailable.");
      return;
    }

    setLoading(true);
    const { data, error: signInErr } = await supabase.auth.signInWithPassword({
      email: email.trim(),
      password,
    });

    if (signInErr || !data.user) {
      setLoading(false);
      setError(signInErr?.message ?? "Invalid email or password.");
      return;
    }

    const { data: profile, error: profErr } = await supabase
      .from("profiles")
      .select("role")
      .eq("id", data.user.id)
      .single();

    if (profErr || profile?.role !== "admin") {
      await supabase.auth.signOut();
      setLoading(false);
      setError("Access denied. This account does not have admin privileges.");
      return;
    }

    setLoading(false);
    router.push("/admin");
    router.refresh();
  }

  return (
    <main className="flex min-h-screen items-center justify-center px-4 py-12">
      <div className="card w-full max-w-md p-8">
        <div className="flex items-center gap-2">
          <span className="flex h-9 w-9 items-center justify-center rounded-full bg-mustard text-lg">
            🌾
          </span>
          <span className="font-heading text-2xl font-bold text-mud">{content.brandName}</span>
        </div>

        <h1 className="mt-6 text-3xl font-bold text-mud-deep">Admin login</h1>

        <form onSubmit={handleSubmit} className="mt-6 space-y-4">
          <div>
            <label htmlFor="admin-email" className="block text-sm font-medium text-mud">
              Email
            </label>
            <input
              id="admin-email"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="mt-1 w-full rounded-btn border border-mud/20 px-4 py-2.5 focus:outline-none focus:ring-2 focus:ring-mustard"
            />
          </div>
          <div>
            <label htmlFor="admin-password" className="block text-sm font-medium text-mud">
              Password
            </label>
            <input
              id="admin-password"
              type="password"
              required
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="mt-1 w-full rounded-btn border border-mud/20 px-4 py-2.5 focus:outline-none focus:ring-2 focus:ring-mustard"
            />
          </div>
          {error && (
            <p role="alert" className="text-sm text-clay">
              {error}
            </p>
          )}
          <button type="submit" disabled={loading} className="btn-primary w-full disabled:opacity-60">
            {loading ? "Logging in…" : "Log in"}
          </button>
        </form>
      </div>
    </main>
  );
}
