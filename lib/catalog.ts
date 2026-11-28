import {
  calcDeliveryPaise,
  DELIVERY_FEE_PAISE,
  formatPaise as formatCartPaise,
  FREE_DELIVERY_PAISE,
} from "./cart";
import { categoryImage, productImage } from "./images";
import { categories as demoCategories, CURRENCY, products as demoProducts } from "./products";
import { hasSupabaseConfig } from "./supabase/config";
import { createServerSupabase } from "./supabase/server";

export { calcDeliveryPaise, DELIVERY_FEE_PAISE, FREE_DELIVERY_PAISE };
export const formatPaise = (paise: number) => formatCartPaise(paise, CURRENCY);

export type Category = {
  id: string;
  name: string;
  slug: string;
  emoji: string;
  image_url: string;
  sort_order: number;
};

export type ProductVariant = {
  id: string;
  product_id: string;
  sku: string;
  unit: string;
  price_paise: number;
  stock_qty: number;
  low_stock_at: number;
  sort_order: number;
  is_active: boolean;
};

export type Product = {
  id: string;
  slug: string;
  name: string;
  description: string;
  category_id: string;
  category: string;
  origin: string;
  certification: string;
  tags: string[];
  emoji: string;
  image_url: string;
  bestseller: boolean;
  status: "active" | "hidden" | "archived";
  variants: ProductVariant[];
};

function slugify(input: string): string {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "");
}

function fallbackCategories(): Category[] {
  return demoCategories.map((c, idx) => ({
    id: `demo-cat-${idx}`,
    name: c.name,
    slug: slugify(c.name),
    emoji: c.emoji,
    image_url: categoryImage(c.name),
    sort_order: idx + 1,
  }));
}

function fallbackProducts(): Product[] {
  return demoProducts.map((p, idx) => ({
    id: `demo-prod-${idx}`,
    slug: p.slug,
    name: p.name,
    description: p.description,
    category_id: `demo-cat-${demoCategories.findIndex((c) => c.name === p.category)}`,
    category: p.category,
    origin: p.origin,
    certification: p.certification,
    tags: p.tags,
    emoji: p.emoji,
    image_url: productImage(p.slug),
    bestseller: Boolean(p.bestseller),
    status: "active",
    variants: [
      {
        id: p.slug,
        product_id: `demo-prod-${idx}`,
        sku: p.slug.toUpperCase(),
        unit: p.unit,
        price_paise: Math.round(p.price * 100),
        stock_qty: 20,
        low_stock_at: 5,
        sort_order: 1,
        is_active: true,
      },
    ],
  }));
}

type ProductRow = {
  id: string;
  slug: string;
  name: string;
  description: string;
  category_id: string;
  origin: string;
  certification: string;
  tags: string[] | null;
  emoji: string;
  image_url: string;
  bestseller: boolean;
  status: "active" | "hidden" | "archived";
  categories: { name: string } | null;
  product_variants: ProductVariant[] | null;
};

function mapProductRow(row: ProductRow, onlyActiveVariants: boolean): Product {
  const variants = (row.product_variants ?? [])
    .filter((v) => !onlyActiveVariants || v.is_active)
    .sort((a, b) => a.sort_order - b.sort_order);

  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    description: row.description,
    category_id: row.category_id,
    category: row.categories?.name ?? "",
    origin: row.origin,
    certification: row.certification,
    tags: row.tags ?? [],
    emoji: row.emoji,
    image_url: row.image_url || productImage(row.slug),
    bestseller: row.bestseller,
    status: row.status,
    variants,
  };
}

export async function getCategories(): Promise<Category[]> {
  if (!hasSupabaseConfig()) return fallbackCategories();
  const supabase = createServerSupabase();
  if (!supabase) return fallbackCategories();

  const { data, error } = await supabase
    .from("categories")
    .select("id, name, slug, emoji, image_url, sort_order")
    .order("sort_order", { ascending: true });

  if (error || !data) {
    console.error("getCategories error:", error?.message);
    return [];
  }

  return data.map((c) => ({
    ...c,
    image_url: c.image_url || categoryImage(c.name),
  }));
}

export async function getProducts(opts?: {
  includeHidden?: boolean;
}): Promise<Product[]> {
  const includeHidden = Boolean(opts?.includeHidden);
  if (!hasSupabaseConfig()) return fallbackProducts();
  const supabase = createServerSupabase();
  if (!supabase) return fallbackProducts();

  let query = supabase
    .from("products")
    .select(
      "id, slug, name, description, category_id, origin, certification, tags, emoji, image_url, bestseller, status, categories(name), product_variants(id, product_id, sku, unit, price_paise, stock_qty, low_stock_at, sort_order, is_active)"
    )
    .order("bestseller", { ascending: false })
    .order("name", { ascending: true });

  if (!includeHidden) {
    query = query.eq("status", "active");
  }

  const { data, error } = await query;
  if (error || !data) {
    console.error("getProducts error:", error?.message);
    return [];
  }

  return (data as unknown as ProductRow[]).map((row) =>
    mapProductRow(row, !includeHidden)
  );
}

export async function getProductBySlug(slug: string): Promise<Product | null> {
  if (!hasSupabaseConfig()) {
    return fallbackProducts().find((p) => p.slug === slug) ?? null;
  }
  const supabase = createServerSupabase();
  if (!supabase) return null;

  const { data, error } = await supabase
    .from("products")
    .select(
      "id, slug, name, description, category_id, origin, certification, tags, emoji, image_url, bestseller, status, categories(name), product_variants(id, product_id, sku, unit, price_paise, stock_qty, low_stock_at, sort_order, is_active)"
    )
    .eq("slug", slug)
    .eq("status", "active")
    .single();

  if (error || !data) return null;
  return mapProductRow(data as unknown as ProductRow, true);
}
