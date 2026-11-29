"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { validatePhone } from "@/lib/phone";
import { createClient } from "@/lib/supabase/client";

function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const rawNext = params.get("next") ?? "/account";
  const nextPath = rawNext.startsWith("/") && !rawNext.startsWith("//") ? rawNext : "/account";
  const completePhoneParam = params.get("completePhone") === "1";

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [phone, setPhone] = useState("");
  const [pendingUserId, setPendingUserId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!completePhoneParam) return;
    const supabase = createClient();
    if (!supabase) return;
    void (async () => {
      const { data } = await supabase.auth.getUser();
      if (data.user) setPendingUserId(data.user.id);
    })();
  }, [completePhoneParam]);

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
      .select("phone")
      .eq("id", data.user.id)
      .maybeSingle();

    if (profErr) {
      setLoading(false);
      setError(profErr.message);
      return;
    }

    const existingPhone = profile?.phone?.trim() ?? "";
    if (!existingPhone || !validatePhone(existingPhone).ok) {
      setLoading(false);
      setPendingUserId(data.user.id);
      return;
    }

    setLoading(false);
    router.push(nextPath);
    router.refresh();
  }

  async function handlePhoneSave(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    const phoneCheck = validatePhone(phone);
    if (!phoneCheck.ok) {
      setError(phoneCheck.error);
      return;
    }

    const supabase = createClient();
    if (!supabase || !pendingUserId) {
      setError("Please sign in again.");
      return;
    }

    setLoading(true);
    const { error: updateErr } = await supabase
      .from("profiles")
      .update({ phone: phoneCheck.value })
      .eq("id", pendingUserId);
    setLoading(false);

    if (updateErr) {
      setError(updateErr.message);
      return;
    }

    router.push(nextPath);
    router.refresh();
  }

  if (pendingUserId) {
    return (
      <div className="container-x py-16">
        <div className="card mx-auto max-w-md p-8">
          <h1 className="text-3xl font-bold">Add phone number</h1>
          <p className="mt-2 text-sm text-mud">
            Please add a phone number to complete your profile and continue.
          </p>

          <form onSubmit={handlePhoneSave} className="mt-6 space-y-4">
            <div>
              <label className="block text-sm font-medium text-mud">Phone number</label>
              <input
                type="tel"
                required
                placeholder="+91 98765 43210"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                className="mt-1 w-full rounded-btn border border-mud/20 px-4 py-2.5 focus:outline-none focus:ring-2 focus:ring-mustard"
              />
              <p className="mt-1 text-xs text-mud/70">
                Indian (+91) or international number in E.164 format.
              </p>
            </div>
            {error && <p className="text-sm text-clay">{error}</p>}
            <button type="submit" disabled={loading} className="btn-primary w-full disabled:opacity-60">
              {loading ? "Saving…" : "Save and continue"}
            </button>
          </form>
        </div>
      </div>
    );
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
