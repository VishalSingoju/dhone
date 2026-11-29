"use client";

import { useState } from "react";

export type AdminSummary = {
  id: string;
  email: string;
  full_name: string;
  created_at: string;
};

export default function AdminsClient({
  initialAdmins,
  currentUserId,
}: {
  initialAdmins: AdminSummary[];
  currentUserId: string;
}) {
  const [admins, setAdmins] = useState<AdminSummary[]>(initialAdmins);
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setMessage("");
    setSubmitting(true);

    const res = await fetch("/api/admin/admins", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        full_name: fullName.trim(),
        email: email.trim(),
        password,
      }),
    });
    const data = await res.json().catch(() => ({}));
    setSubmitting(false);

    if (!res.ok) {
      setError(data.error ?? "Failed to create admin.");
      return;
    }

    if (data.admin) {
      setAdmins((prev) => [...prev, data.admin as AdminSummary]);
    }
    setFullName("");
    setEmail("");
    setPassword("");
    setMessage("Admin account created.");
  }

  async function handleDelete(id: string) {
    setError("");
    setMessage("");
    setDeletingId(id);

    const res = await fetch("/api/admin/admins", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id }),
    });
    const data = await res.json().catch(() => ({}));
    setDeletingId(null);

    if (!res.ok) {
      setError(data.error ?? "Failed to delete admin.");
      return;
    }

    setAdmins((prev) => prev.filter((a) => a.id !== id));
    setMessage("Admin account deleted.");
  }

  return (
    <div className="space-y-8">
      <form onSubmit={handleCreate} className="card space-y-4 p-6">
        <h3 className="text-lg font-bold">Add new admin</h3>
        <div className="grid gap-4 sm:grid-cols-3">
          <div>
            <label className="block text-sm font-medium text-mud">Full name</label>
            <input
              type="text"
              placeholder="Admin name"
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              className="mt-1 w-full rounded-btn border border-mud/20 px-4 py-2 focus:outline-none focus:ring-2 focus:ring-mustard"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-mud">Email</label>
            <input
              type="email"
              required
              placeholder="admin@dhone.in"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="mt-1 w-full rounded-btn border border-mud/20 px-4 py-2 focus:outline-none focus:ring-2 focus:ring-mustard"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-mud">Password</label>
            <input
              type="password"
              required
              minLength={8}
              placeholder="Min 8 characters"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="mt-1 w-full rounded-btn border border-mud/20 px-4 py-2 focus:outline-none focus:ring-2 focus:ring-mustard"
            />
          </div>
        </div>
        {error && <p className="text-sm text-clay">{error}</p>}
        {message && <p className="text-sm text-leaf">{message}</p>}
        <button
          type="submit"
          disabled={submitting}
          className="btn-primary disabled:opacity-60"
        >
          {submitting ? "Creating…" : "Add admin"}
        </button>
      </form>

      <div className="overflow-hidden rounded-2xl border border-mud/10 bg-white shadow-sm">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-mud/15 bg-mustard-cream/60 text-xs uppercase text-mud">
            <tr>
              <th className="px-4 py-3">Name</th>
              <th className="px-4 py-3">Email</th>
              <th className="px-4 py-3 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-mud/10">
            {admins.map((admin) => {
              const isSelf = admin.id === currentUserId;
              return (
                <tr key={admin.id}>
                  <td className="px-4 py-3 font-medium">
                    {admin.full_name || "—"}
                    {isSelf && (
                      <span className="ml-2 rounded-full bg-mustard-cream px-2 py-0.5 text-xs text-mud">
                        You
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-mud">{admin.email}</td>
                  <td className="px-4 py-3 text-right">
                    {!isSelf && (
                      <button
                        type="button"
                        disabled={deletingId === admin.id}
                        onClick={() => handleDelete(admin.id)}
                        className="rounded-btn border border-clay/30 px-3 py-1 text-xs font-semibold text-clay hover:bg-clay/10 disabled:opacity-60"
                      >
                        {deletingId === admin.id ? "Deleting…" : "Delete"}
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
