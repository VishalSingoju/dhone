import { Suspense } from "react";
import { getCategories, getProducts } from "@/lib/catalog";
import ShopClient from "./ShopClient";

export const metadata = { title: "Shop | Dhone" };
export const dynamic = "force-dynamic";

export default async function ShopPage() {
  const [categories, products] = await Promise.all([
    getCategories(),
    getProducts(),
  ]);

  return (
    <Suspense fallback={<div className="container-x py-20">Loading…</div>}>
      <ShopClient categories={categories} products={products} />
    </Suspense>
  );
}
