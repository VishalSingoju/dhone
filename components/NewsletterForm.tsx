"use client";

import { useState } from "react";

type Props = {
  placeholder: string;
  button: string;
};

export default function NewsletterForm({ placeholder, button }: Props) {
  const [email, setEmail] = useState("");
  const [joined, setJoined] = useState(false);

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!email.trim()) return;
    // shortcut: client-only confirmation, wire to email/DB API when backend is added
    setJoined(true);
    setEmail("");
  }

  if (joined) {
    return (
      <p className="mt-6 font-semibold text-mud-deep" role="status">
        You&apos;re on the list! Watch your inbox for 10% off.
      </p>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="mx-auto mt-6 flex max-w-md flex-col gap-3 sm:flex-row">
      <input
        type="email"
        required
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        placeholder={placeholder}
        aria-label="Email address"
        className="flex-1 rounded-btn border-0 px-4 py-3 text-mud-deep focus:outline-none focus:ring-2 focus:ring-mud"
      />
      <button type="submit" className="rounded-btn bg-mud px-6 py-3 font-semibold text-white hover:bg-mud-deep">
        {button}
      </button>
    </form>
  );
}
