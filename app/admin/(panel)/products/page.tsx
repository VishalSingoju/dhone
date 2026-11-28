import { getCategories, getProducts } from "@/lib/catalog";
import AdminProductsClient from "./AdminProductsClient";

export const dynamic = "force-dynamic";

export default async function AdminProductsPage() {
  const [categories, products] = await Promise.all([
    getCategories(),
    getProducts({ includeHidden: true }),
  ]);

  return <AdminProductsClient categories={categories} initialProducts={products} />;
}
