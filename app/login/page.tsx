"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { createClient } from "@/lib/supabase/client";

function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const rawNext = params.get("next") ?? "/account";
  const nextPath = rawNext.startsWith("/") && !rawNext.startsWith("//") ? rawNext : "/account";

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
    const { error: signInErr } = await supabase.auth.signInWithPassword({
      email: email.trim(),
      password,
    });
    setLoading(false);
    if (signInErr) {
      setError(signInErr.message);
      return;
    }
    router.push(nextPath);
    router.refresh();
  }

  return (
    <div className="container-x py-16">
      <div className="card mx-auto max-w-md p-8">
        <h1 className="text-3xl font-bold">Sign in</h1>
        <p className="mt-2 text-sm text-mud">
          Access your saved cart, delivery addresses, and order history.
        </p>

        <form onSubmit={handleSubmit} className="mt-6 space-y-4">
          <div>
            <label className="block text-sm font-medium text-mud">Email</label>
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
            {loading ? "Signing in…" : "Sign in"}
          </button>
        </form>

        <p className="mt-6 text-center text-sm text-mud">
          New to Dhone?{" "}
          <Link href="/register" className="font-semibold underline">
            Create an account
          </Link>
        </p>
      </div>
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense fallback={<div className="container-x py-16">Loading…</div>}>
      <LoginForm />
    </Suspense>
  );
}
