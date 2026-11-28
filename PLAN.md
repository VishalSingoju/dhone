# Dhone Storefront -> Real Backend Implementation Plan

**Status:** Approved decisions locked in; executing Phases 1–6.  
**Stack:** Next.js 14 (App Router) · Supabase (PostgreSQL + Supabase Auth via `@supabase/ssr`) · Resend (order confirmation emails)

---

## Locked-In Decisions

- **Database & Auth:** Supabase (PostgreSQL + Supabase Auth with email/password).
- **Email Provider:** Resend (`RESEND_API_KEY`, `EMAIL_FROM`).
- **Product Model:** Multiple size variants per product (`product_variants` table with per-variant `sku`, `unit`, `price_paise`, `stock_qty`, `low_stock_at`).
- **Accounts & Checkout:** Customer accounts (`profiles`, `addresses`, `/account`) + guest checkout allowed.
- **Pricing Note:** Seed script preserves values from `lib/products.ts` as integer paise (`price * 100`); update product/variant prices and `FREE_DELIVERY_PAISE` / `DELIVERY_FEE_PAISE` for production INR values via `/admin`.

### Explicitly Deferred (Out of Scope Now)
- Online payment gateway & webhooks (orders start as `pending_payment` / `placed` demo-real orders without card/UPI collection)
- Courier / delivery aggregator integration
- Cloudflare R2 image uploads (images use `/images/...` paths or URLs)
- Coupons, reviews, PDF invoices, SMS/WhatsApp

---

## Architecture & Security Boundaries

1. **Public reads via Supabase Anon key (`lib/supabase/server.ts`, `lib/supabase/client.ts`)** with Row-Level Security (RLS):
   - Public can read `categories`, active `products`, and active `product_variants`.
   - Authenticated users can read/write only their own `profiles`, `addresses`, `carts`, `cart_items`, and read their own `orders`/`order_items`.
2. **Privileged writes (`admin` actions, stock adjustments, `place_order`, `cancel_order`, `email_logs`)** run on the server using the **Supabase Service Role client** (`lib/supabase/admin.ts`) after verifying session/role, or inside atomic PostgreSQL `SECURITY DEFINER` RPC functions (`place_order`, `cancel_order`, `adjust_stock`).
3. **Never trust the browser:** `place_order` RPC computes `subtotal_paise`, `delivery_paise`, and `total_paise` from `product_variants` inside a single PostgreSQL transaction, locks variant rows (`FOR UPDATE`) to prevent overselling, decrements `stock_qty`, snapshots variant name/unit/price into `order_items`, and logs `stock_movements`.

---

## Database Schema (`supabase/migrations/001_init.sql`)

| Table | Key Columns |
|---|---|
| `profiles` | `id` (FK `auth.users`), `email`, `full_name`, `phone`, `role` (`customer` \| `admin`), `created_at` |
| `addresses` | `id`, `user_id`, `label`, `recipient_name`, `phone`, `line1`, `line2`, `city`, `state`, `postal_code`, `is_default` |
| `categories` | `id`, `name`, `slug`, `emoji`, `image_url`, `sort_order` |
| `products` | `id`, `slug`, `name`, `description`, `category_id`, `origin`, `certification`, `tags` (`text[]`), `emoji`, `image_url`, `bestseller`, `status` (`active` \| `hidden` \| `archived`) |
| `product_variants` | `id`, `product_id`, `sku`, `unit`, `price_paise`, `stock_qty`, `low_stock_at`, `sort_order`, `is_active` |
| `stock_movements` | `id`, `variant_id`, `delta`, `reason` (`order` \| `restock` \| `cancel` \| `adjustment`), `note`, `actor_id`, `order_id`, `created_at` |
| `carts` & `cart_items` | `carts(id, user_id)` + `cart_items(id, cart_id, variant_id, qty)` |
| `orders` | `id`, `order_number` (`DH-10001`), `user_id` (nullable), `customer_email`, `customer_name`, `customer_phone`, `shipping_address` (`jsonb`), `status` (`placed` \| `packed` \| `shipped` \| `delivered` \| `cancelled`), `subtotal_paise`, `delivery_paise`, `total_paise`, `created_at` |
| `order_items` | `id`, `order_id`, `product_id`, `variant_id`, `product_name`, `unit`, `price_paise`, `qty` |
| `email_logs` | `id`, `order_id`, `recipient`, `template`, `provider_id`, `status` (`sent` \| `failed`), `error`, `created_at` |

---

## Execution Phases

1. **Setup & Schema**: Install `@supabase/supabase-js`, `@supabase/ssr`, `resend`; add `.env.example`, `supabase/migrations/001_init.sql`, and `supabase/seed.sql`.
2. **Catalog & Variants**: Build `lib/catalog.ts` (Supabase query + graceful fallback to `lib/products.ts` only when Supabase env vars are absent so builds work before keys are pasted); update `/`, `/shop`, `/product/[slug]` with variant selector and stock status.
3. **Cart, Accounts & Orders**: Variant-aware `CartProvider` (syncing `dhone-cart` to DB `carts` on login), `/login`, `/register`, `/account` (profile, addresses, orders), `/cart` checkout calling `POST /api/orders` -> `place_order` RPC -> `/order-success?order=DH-...`.
4. **Admin & Stock Management (`/admin`)**: Server-guarded admin layout (`profiles.role === 'admin'`), `/admin` overview (today's orders, low-stock alerts), `/admin/products` (create/edit/archive products & variants + stock adjustments), `/admin/orders` (status updates, atomic cancel restock, resend confirmation email).
5. **Order Confirmation Emails**: `lib/email.ts` using Resend with Dhone-branded HTML template, non-blocking send after order placement, logged to `email_logs`.
6. **Verification**: Update unit tests (`lib/cart.test.mjs`), run `npx tsc --noEmit` and `npm run build`, and document exact setup steps for Supabase + Resend env keys.
