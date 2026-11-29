"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { parseNonNegInt, parsePositiveRupeesToPaise } from "@/lib/admin-products";
import { formatPaise } from "@/lib/cart";
import type { Category, Product } from "@/lib/catalog";

export default function AdminProductsClient({
  categories,
  initialProducts,
}: {
  categories: Category[];
  initialProducts: Product[];
}) {
  const router = useRouter();
  const [products, setProducts] = useState<Product[]>(initialProducts);
  const [search, setSearch] = useState("");
  const [msg, setMsg] = useState("");
  const [showNew, setShowNew] = useState(false);

  useEffect(() => {
    setProducts(initialProducts);
  }, [initialProducts]);

  const [newForm, setNewForm] = useState({
    name: "",
    slug: "",
    category_id: categories[0]?.id ?? "",
    origin: "",
    certification: "India Organic",
    description: "",
    emoji: "🌿",
    sku: "",
    unit: "500 g",
    priceRupees: "100",
    stockQty: "20",
  });

  const filtered = products.filter((p) =>
    (p.name + " " + p.category + " " + p.slug).toLowerCase().includes(search.toLowerCase())
  );

  async function createProduct(e: React.FormEvent) {
    e.preventDefault();
    setMsg("");
    const pricePaise = parsePositiveRupeesToPaise(newForm.priceRupees);
    if (pricePaise === null) {
      setMsg("Price must be greater than ₹0.");
      return;
    }
    const stockQty = parseNonNegInt(newForm.stockQty);
    if (stockQty === null) {
      setMsg("Stock quantity must be a whole number 0 or greater.");
      return;
    }
    try {
      const res = await fetch("/api/admin/products", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: newForm.name,
          slug: newForm.slug,
          category_id: newForm.category_id,
          origin: newForm.origin,
          certification: newForm.certification,
          description: newForm.description,
          emoji: newForm.emoji,
          variant: {
            sku: newForm.sku,
            unit: newForm.unit,
            price_paise: pricePaise,
            stock_qty: stockQty,
          },
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { id?: string; error?: string };
      if (!res.ok) {
        setMsg(data.error ?? "Failed to create product");
        if (res.status !== 401 && res.status !== 403) router.refresh();
        return;
      }
      const cat = categories.find((c) => c.id === newForm.category_id);
      if (data.id) {
        setProducts((prev) => [
          {
            id: data.id!,
            slug: newForm.slug.trim(),
            name: newForm.name.trim(),
            description: newForm.description,
            origin: newForm.origin,
            certification: newForm.certification,
            tags: [],
            emoji: newForm.emoji,
            image_url: "",
            bestseller: false,
            status: "active",
            category_id: newForm.category_id,
            category: cat?.name ?? "",
            category_slug: cat?.slug ?? "",
            variants: [
              {
                id: data.id!,
                product_id: data.id!,
                sku: newForm.sku.trim().toUpperCase(),
                unit: newForm.unit.trim(),
                price_paise: pricePaise,
                stock_qty: stockQty,
                low_stock_at: 5,
                sort_order: 1,
                is_active: true,
              },
            ],
          },
          ...prev,
        ]);
      }
      setShowNew(false);
      setMsg("Product created.");
      router.refresh();
    } catch {
      setMsg("Network error while creating product.");
    }
  }

  async function updateStatus(p: Product, status: Product["status"]) {
    setMsg("");
    try {
      const res = await fetch("/api/admin/products", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "update_product",
          productId: p.id,
          slug: p.slug,
          fields: { status },
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setMsg(data.error ?? "Failed to update product status");
        if (res.status !== 401 && res.status !== 403) router.refresh();
        return;
      }
      setMsg("Product status updated.");
      router.refresh();
    } catch {
      setMsg("Network error while updating product status.");
      router.refresh();
    }
  }

  async function adjustStock(variantId: string, delta: number, reason: "restock" | "adjustment") {
    setMsg("");
    const note = window.prompt(`Reason note for ${delta > 0 ? `+${delta}` : delta} stock change:`, reason);
    if (note === null) return;
    try {
      const res = await fetch("/api/admin/stock", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ variantId, delta, reason, note }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setMsg(data.error ?? "Stock update failed");
        if (res.status !== 401 && res.status !== 403) router.refresh();
        return;
      }
      setMsg("Stock updated.");
      router.refresh();
    } catch {
      setMsg("Network error while updating stock.");
    }
  }

  async function updateVariantPrice(variantId: string, slug: string, currentPaise: number) {
    const input = window.prompt("New price in ₹ (e.g. 249.00):", (currentPaise / 100).toFixed(2));
    if (input === null) return;
    setMsg("");
    const paise = parsePositiveRupeesToPaise(input);
    if (paise === null) {
      setMsg("Price must be a valid amount greater than ₹0.");
      return;
    }
    try {
      const res = await fetch("/api/admin/products", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "update_variant",
          variantId,
          slug,
          variant: { price_paise: paise },
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setMsg(data.error ?? "Failed to update price");
        if (res.status !== 401 && res.status !== 403) router.refresh();
        return;
      }
      setMsg("Price updated.");
      router.refresh();
    } catch {
      setMsg("Network error while updating price.");
    }
  }

  async function addVariant(p: Product) {
    setMsg("");
    const unit = window.prompt("Size / unit (e.g. 1 kg):");
    if (!unit || !unit.trim()) return;
    const sku = window.prompt("Unique SKU (e.g. DH-RICE-5KG):");
    if (!sku || !sku.trim()) return;
    const price = window.prompt("Price in ₹:", "100");
    if (price === null) return;
    const pricePaise = parsePositiveRupeesToPaise(price);
    if (pricePaise === null) {
      setMsg("Price must be a valid amount greater than ₹0.");
      return;
    }
    const stock = window.prompt("Initial stock quantity:", "10");
    if (stock === null) return;
    const stockQty = parseNonNegInt(stock);
    if (stockQty === null) {
      setMsg("Stock quantity must be a whole number 0 or greater.");
      return;
    }

    try {
      const res = await fetch("/api/admin/products", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "add_variant",
          productId: p.id,
          slug: p.slug,
          variant: {
            unit: unit.trim(),
            sku: sku.trim(),
            price_paise: pricePaise,
            stock_qty: stockQty,
          },
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setMsg(data.error ?? "Failed to add variant");
        router.refresh();
        return;
      }
      setMsg("Variant added.");
      router.refresh();
    } catch {
      setMsg("Network error while adding variant.");
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search products…"
          className="w-full rounded-btn border border-mud/20 bg-white px-4 py-2.5 sm:max-w-xs"
        />
        <button onClick={() => setShowNew((s) => !s)} className="btn-primary">
          {showNew ? "Cancel" : "+ New product"}
        </button>
      </div>

      {msg && <p className="rounded-btn bg-mustard-cream px-4 py-2 text-sm font-medium text-mud">{msg}</p>}

      {showNew && (
        <form onSubmit={createProduct} className="card grid gap-3 p-6 text-sm sm:grid-cols-2">
          <input
            required
            placeholder="Product name"
            value={newForm.name}
            onChange={(e) => setNewForm({ ...newForm, name: e.target.value })}
            className="rounded-btn border border-mud/20 px-3 py-2"
          />
          <input
            required
            placeholder="Slug (e.g. organic-ragi-flour)"
            value={newForm.slug}
            onChange={(e) => setNewForm({ ...newForm, slug: e.target.value })}
            className="rounded-btn border border-mud/20 px-3 py-2"
          />
          <select
            value={newForm.category_id}
            onChange={(e) => setNewForm({ ...newForm, category_id: e.target.value })}
            className="rounded-btn border border-mud/20 px-3 py-2"
          >
            {categories.map((c) => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </select>
          <input
            placeholder="Origin (e.g. Karnataka)"
            value={newForm.origin}
            onChange={(e) => setNewForm({ ...newForm, origin: e.target.value })}
            className="rounded-btn border border-mud/20 px-3 py-2"
          />
          <input
            required
            placeholder="Initial SKU (e.g. DH-RAGI-500G)"
            value={newForm.sku}
            onChange={(e) => setNewForm({ ...newForm, sku: e.target.value })}
            className="rounded-btn border border-mud/20 px-3 py-2"
          />
          <input
            required
            placeholder="Unit (e.g. 500 g)"
            value={newForm.unit}
            onChange={(e) => setNewForm({ ...newForm, unit: e.target.value })}
            className="rounded-btn border border-mud/20 px-3 py-2"
          />
          <input
            required
            type="number"
            min="0.01"
            step="0.01"
            placeholder="Price in ₹"
            value={newForm.priceRupees}
            onChange={(e) => setNewForm({ ...newForm, priceRupees: e.target.value })}
            className="rounded-btn border border-mud/20 px-3 py-2"
          />
          <input
            required
            type="number"
            min="0"
            step="1"
            placeholder="Initial stock"
            value={newForm.stockQty}
            onChange={(e) => setNewForm({ ...newForm, stockQty: e.target.value })}
            className="rounded-btn border border-mud/20 px-3 py-2"
          />
          <textarea
            placeholder="Description"
            value={newForm.description}
            onChange={(e) => setNewForm({ ...newForm, description: e.target.value })}
            className="rounded-btn border border-mud/20 px-3 py-2 sm:col-span-2"
          />
          <button type="submit" className="btn-primary sm:col-span-2">
            Create product
          </button>
        </form>
      )}

      <div className="space-y-4">
        {filtered.map((p) => (
          <div key={p.id} className="card p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <span className="mr-2 text-xl">{p.emoji}</span>
                <span className="font-heading text-lg font-bold">{p.name}</span>
                <span className="ml-2 text-xs text-mud/70">{p.category} · /{p.slug}</span>
              </div>
              <div className="flex items-center gap-2 text-xs">
                <select
                  value={p.status}
                  onChange={(e) => updateStatus(p, e.target.value as Product["status"])}
                  className="rounded-btn border border-mud/20 bg-white px-2 py-1 font-semibold"
                >
                  <option value="active">Active</option>
                  <option value="hidden">Hidden</option>
                  <option value="archived">Archived</option>
                </select>
                <button
                  onClick={() => addVariant(p)}
                  className="rounded-btn bg-mustard-cream px-3 py-1 font-semibold text-mud hover:bg-mustard"
                >
                  + Size
                </button>
              </div>
            </div>

            <div className="mt-4 overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-mud/10 text-xs text-mud/70">
                  <tr>
                    <th className="py-2">SKU</th>
                    <th className="py-2">Size</th>
                    <th className="py-2">Price</th>
                    <th className="py-2">Stock</th>
                    <th className="py-2 text-right">Quick stock</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-mud/10">
                  {p.variants.map((v) => (
                    <tr key={v.id}>
                      <td className="py-2 font-mono text-xs">{v.sku}</td>
                      <td className="py-2">{v.unit}</td>
                      <td className="py-2">
                        <button
                          onClick={() => updateVariantPrice(v.id, p.slug, v.price_paise)}
                          className="font-semibold underline"
                          title="Click to edit price"
                        >
                          {formatPaise(v.price_paise)}
                        </button>
                      </td>
                      <td className={`py-2 font-bold ${v.stock_qty <= v.low_stock_at ? "text-clay" : ""}`}>
                        {v.stock_qty}
                      </td>
                      <td className="py-2 text-right">
                        <div className="inline-flex gap-1 text-xs">
                          <button
                            onClick={() => adjustStock(v.id, 10, "restock")}
                            className="rounded border border-mud/20 px-2 py-1 hover:bg-mustard-cream"
                          >
                            +10
                          </button>
                          <button
                            onClick={() => adjustStock(v.id, 1, "restock")}
                            className="rounded border border-mud/20 px-2 py-1 hover:bg-mustard-cream"
                          >
                            +1
                          </button>
                          <button
                            onClick={() => adjustStock(v.id, -1, "adjustment")}
                            className="rounded border border-mud/20 px-2 py-1 text-clay hover:bg-mustard-cream"
                          >
                            −1
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
