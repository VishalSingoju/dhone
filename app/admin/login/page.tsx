"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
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
      setError("Supabase is not configured yet.");
      return;
    }

    setLoading(true);
    const { data, error: signInErr } = await supabase.auth.signInWithPassword({
      email: email.trim(),
      password,
    });

    if (signInErr || !data.user) {
      setLoading(false);
      setError(signInErr?.message ?? "Sign in failed.");
      return;
    }

    const { data: profile, error: profErr } = await supabase
      .from("profiles")
      .select("role")
      .eq("id", data.user.id)
      .single();

    setLoading(false);

    if (profErr) {
      setError(profErr.message);
      return;
    }

    if (profile?.role !== "admin") {
      await supabase.auth.signOut();
      setError("This account does not have admin access.");
      return;
    }

    router.push("/admin");
    router.refresh();
  }

  return (
    <div className="container-x py-16">
      <div className="card mx-auto max-w-md p-8">
        <span className="badge">Admin</span>
        <h1 className="mt-3 text-3xl font-bold">Admin sign in</h1>
        <p className="mt-2 text-sm text-mud">
          Manage products, stock levels, and customer orders.
        </p>

        <form onSubmit={handleSubmit} className="mt-6 space-y-4">
          <div>
            <label className="block text-sm font-medium text-mud">Admin email</label>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="mt-1 w-full rounded-btn border border-mud/20 px-4 py-2.5 focus:outline-none focus:ring-2 focus:ring-mustard"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-mud">Password</label>
            <input
              type="password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="mt-1 w-full rounded-btn border border-mud/20 px-4 py-2.5 focus:outline-none focus:ring-2 focus:ring-mustard"
            />
          </div>
          {error && <p className="text-sm text-clay">{error}</p>}
          <button type="submit" disabled={loading} className="btn-primary w-full disabled:opacity-60">
            {loading ? "Signing in…" : "Sign in to Admin"}
          </button>
        </form>

        <p className="mt-6 text-center text-xs text-mud/70">
          <Link href="/" className="underline">
            Back to storefront
          </Link>
        </p>
      </div>
    </div>
  );
}
