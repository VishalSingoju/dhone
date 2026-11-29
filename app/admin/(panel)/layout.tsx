import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "Admin | Dhone",
  robots: { index: false, follow: false },
};

export default async function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const { user, profile } = await getSessionUser();
  if (!user) redirect("/admin/login");

  if (profile?.role !== "admin") {
    return (
      <main className="container-x py-20 text-center">
        <h1 className="text-3xl font-bold text-mud-deep">Access denied</h1>
        <p className="mx-auto mt-3 max-w-md text-sm text-mud">
          Your account does not have permission to access this area.
        </p>
      </main>
    );
  }

  return (
    <div className="container-x py-10">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-mud/15 pb-4">
        <div>
          <span className="badge">Admin</span>
          <h1 className="mt-1 text-2xl font-bold">Dhone Store Manager</h1>
        </div>
        <nav className="flex flex-wrap gap-2 text-sm font-semibold">
          <Link href="/admin" className="rounded-btn bg-mustard-cream px-4 py-2 text-mud hover:bg-mustard">
            Overview
          </Link>
          <Link href="/admin/products" className="rounded-btn bg-mustard-cream px-4 py-2 text-mud hover:bg-mustard">
            Products &amp; Stock
          </Link>
          <Link href="/admin/orders" className="rounded-btn bg-mustard-cream px-4 py-2 text-mud hover:bg-mustard">
            Orders
          </Link>
          <Link href="/admin/admins" className="rounded-btn bg-mustard-cream px-4 py-2 text-mud hover:bg-mustard">
            Admins
          </Link>
        </nav>
      </div>
      <div className="mt-8">{children}</div>
    </div>
  );
}
