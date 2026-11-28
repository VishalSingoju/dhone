-- Dhone E-Commerce Initial Schema (Supabase PostgreSQL)
-- Run in Supabase SQL Editor or via `supabase db push`.

create extension if not exists pgcrypto;

create sequence if not exists public.order_number_seq start 10001;

-- Profiles (linked to Supabase Auth users)
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null,
  full_name text not null default '',
  phone text not null default '',
  role text not null default 'customer' check (role in ('customer', 'admin')),
  created_at timestamptz not null default now()
);

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, email, full_name)
  values (
    new.id,
    coalesce(new.email, ''),
    coalesce(new.raw_user_meta_data ->> 'full_name', '')
  )
  on conflict (id) do update
    set email = excluded.email;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and role = 'admin'
  );
$$;

-- Saved customer addresses
create table if not exists public.addresses (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  label text not null default 'Home',
  recipient_name text not null,
  phone text not null,
  line1 text not null,
  line2 text not null default '',
  city text not null,
  state text not null,
  postal_code text not null,
  is_default boolean not null default false,
  created_at timestamptz not null default now()
);

-- Catalog: Categories, Products, Product Variants
create table if not exists public.categories (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  slug text not null unique,
  emoji text not null default '🌿',
  image_url text not null default '',
  sort_order integer not null default 0,
  created_at timestamptz not null default now()
);

create table if not exists public.products (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique,
  name text not null,
  description text not null default '',
  category_id uuid not null references public.categories(id),
  origin text not null default '',
  certification text not null default '',
  tags text[] not null default '{}',
  emoji text not null default '🌿',
  image_url text not null default '',
  bestseller boolean not null default false,
  status text not null default 'active' check (status in ('active', 'hidden', 'archived')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.product_variants (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references public.products(id) on delete cascade,
  sku text not null unique,
  unit text not null,
  price_paise integer not null check (price_paise >= 0),
  stock_qty integer not null default 0 check (stock_qty >= 0),
  low_stock_at integer not null default 5 check (low_stock_at >= 0),
  sort_order integer not null default 0,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_products_category_status on public.products(category_id, status);
create index if not exists idx_variants_product on public.product_variants(product_id, sort_order);

-- Persistent server carts (logged-in customers)
create table if not exists public.carts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references public.profiles(id) on delete cascade,
  updated_at timestamptz not null default now()
);

create table if not exists public.cart_items (
  id uuid primary key default gen_random_uuid(),
  cart_id uuid not null references public.carts(id) on delete cascade,
  variant_id uuid not null references public.product_variants(id) on delete cascade,
  qty integer not null check (qty > 0),
  unique (cart_id, variant_id)
);

-- Orders & Order Items
create table if not exists public.orders (
  id uuid primary key default gen_random_uuid(),
  order_number text not null unique default ('DH-' || nextval('public.order_number_seq')),
  user_id uuid references public.profiles(id) on delete set null,
  customer_email text not null,
  customer_name text not null,
  customer_phone text not null,
  shipping_address jsonb not null,
  status text not null default 'placed' check (status in ('placed', 'packed', 'shipped', 'delivered', 'cancelled')),
  subtotal_paise integer not null check (subtotal_paise >= 0),
  delivery_paise integer not null check (delivery_paise >= 0),
  total_paise integer not null check (total_paise >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.order_items (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete cascade,
  product_id uuid references public.products(id) on delete set null,
  variant_id uuid references public.product_variants(id) on delete set null,
  product_name text not null,
  unit text not null,
  sku text not null,
  price_paise integer not null check (price_paise >= 0),
  qty integer not null check (qty > 0)
);

create index if not exists idx_orders_user_created on public.orders(user_id, created_at desc);
create index if not exists idx_orders_created on public.orders(created_at desc);

-- Stock Movement Ledger
create table if not exists public.stock_movements (
  id uuid primary key default gen_random_uuid(),
  variant_id uuid not null references public.product_variants(id) on delete cascade,
  delta integer not null,
  reason text not null check (reason in ('order', 'restock', 'cancel', 'adjustment')),
  note text not null default '',
  actor_id uuid references public.profiles(id) on delete set null,
  order_id uuid references public.orders(id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists idx_stock_movements_variant on public.stock_movements(variant_id, created_at desc);

-- Email Audit Log
create table if not exists public.email_logs (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete cascade,
  recipient text not null,
  template text not null,
  provider_id text,
  status text not null check (status in ('sent', 'failed')),
  error text,
  created_at timestamptz not null default now()
);

-- Row Level Security
alter table public.profiles enable row level security;
alter table public.addresses enable row level security;
alter table public.categories enable row level security;
alter table public.products enable row level security;
alter table public.product_variants enable row level security;
alter table public.carts enable row level security;
alter table public.cart_items enable row level security;
alter table public.orders enable row level security;
alter table public.order_items enable row level security;
alter table public.stock_movements enable row level security;
alter table public.email_logs enable row level security;

-- Public catalog read policies
create policy "Public read categories" on public.categories
  for select using (true);

create policy "Public read active products" on public.products
  for select using (status = 'active' or public.is_admin());

create policy "Public read active variants" on public.product_variants
  for select using (is_active = true or public.is_admin());

-- User-owned data policies
create policy "Users read own profile" on public.profiles
  for select using (id = auth.uid() or public.is_admin());

create policy "Users update own profile without escalating role" on public.profiles
  for update using (id = auth.uid())
  with check (id = auth.uid() and role = (select p.role from public.profiles p where p.id = auth.uid()));

create policy "Users manage own addresses" on public.addresses
  for all using (user_id = auth.uid())
  with check (user_id = auth.uid());

create policy "Users manage own cart" on public.carts
  for all using (user_id = auth.uid())
  with check (user_id = auth.uid());

create policy "Users manage own cart items" on public.cart_items
  for all using (
    exists (select 1 from public.carts c where c.id = cart_id and c.user_id = auth.uid())
  )
  with check (
    exists (select 1 from public.carts c where c.id = cart_id and c.user_id = auth.uid())
  );

create policy "Users read own orders" on public.orders
  for select using (user_id = auth.uid() or public.is_admin());

create policy "Users read own order items" on public.order_items
  for select using (
    exists (select 1 from public.orders o where o.id = order_id and (o.user_id = auth.uid() or public.is_admin()))
  );

-- Atomic RPC: place order, lock variants, verify & deduct stock, snapshot prices
create or replace function public.place_order(
  p_user_id uuid,
  p_email text,
  p_name text,
  p_phone text,
  p_address jsonb,
  p_items jsonb,
  p_free_delivery_paise integer default 3000,
  p_delivery_fee_paise integer default 350
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order_id uuid;
  v_order_number text;
  v_subtotal integer := 0;
  v_delivery integer := 0;
  v_total integer := 0;
  v_item record;
  v_var record;
  v_result_items jsonb := '[]'::jsonb;
begin
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'Cart is empty';
  end if;

  insert into public.orders (
    user_id, customer_email, customer_name, customer_phone,
    shipping_address, status, subtotal_paise, delivery_paise, total_paise
  )
  values (
    p_user_id, trim(p_email), trim(p_name), trim(p_phone),
    p_address, 'placed', 0, 0, 0
  )
  returning id, order_number into v_order_id, v_order_number;

  -- Aggregate duplicate variant IDs and lock in deterministic ID order to avoid deadlocks
  for v_item in
    select
      (elem ->> 'variant_id')::uuid as variant_id,
      sum((elem ->> 'qty')::integer)::integer as qty
    from jsonb_array_elements(p_items) as elem
    group by 1
    order by 1
  loop
    if v_item.qty is null or v_item.qty <= 0 then
      raise exception 'Invalid quantity for variant %', v_item.variant_id;
    end if;

    select
      pv.id, pv.product_id, pv.sku, pv.unit, pv.price_paise, pv.stock_qty, pv.is_active,
      p.name as product_name, p.status as product_status
    into v_var
    from public.product_variants pv
    join public.products p on p.id = pv.product_id
    where pv.id = v_item.variant_id
    for update of pv;

    if not found or not v_var.is_active or v_var.product_status <> 'active' then
      raise exception 'Product variant is unavailable';
    end if;

    if v_var.stock_qty < v_item.qty then
      raise exception 'Insufficient stock for % (%) — only % left', v_var.product_name, v_var.unit, v_var.stock_qty;
    end if;

    update public.product_variants
    set stock_qty = stock_qty - v_item.qty, updated_at = now()
    where id = v_var.id;

    insert into public.order_items (
      order_id, product_id, variant_id, product_name, unit, sku, price_paise, qty
    ) values (
      v_order_id, v_var.product_id, v_var.id, v_var.product_name, v_var.unit, v_var.sku, v_var.price_paise, v_item.qty
    );

    insert into public.stock_movements (
      variant_id, delta, reason, note, actor_id, order_id
    ) values (
      v_var.id, -v_item.qty, 'order', 'Order ' || v_order_number, p_user_id, v_order_id
    );

    v_subtotal := v_subtotal + (v_var.price_paise * v_item.qty);
    v_result_items := v_result_items || jsonb_build_object(
      'product_name', v_var.product_name,
      'unit', v_var.unit,
      'qty', v_item.qty,
      'price_paise', v_var.price_paise
    );
  end loop;

  v_delivery := case when v_subtotal >= p_free_delivery_paise then 0 else p_delivery_fee_paise end;
  v_total := v_subtotal + v_delivery;

  update public.orders
  set subtotal_paise = v_subtotal,
      delivery_paise = v_delivery,
      total_paise = v_total,
      updated_at = now()
  where id = v_order_id;

  if p_user_id is not null then
    delete from public.cart_items ci
    using public.carts c
    where ci.cart_id = c.id and c.user_id = p_user_id;
  end if;

  return jsonb_build_object(
    'order_id', v_order_id,
    'order_number', v_order_number,
    'subtotal_paise', v_subtotal,
    'delivery_paise', v_delivery,
    'total_paise', v_total,
    'items', v_result_items
  );
end;
$$;

-- Atomic RPC: cancel order and restore stock
create or replace function public.cancel_order(
  p_order_id uuid,
  p_actor_id uuid default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order record;
  v_oi record;
begin
  select * into v_order from public.orders where id = p_order_id for update;
  if not found then
    raise exception 'Order not found';
  end if;

  if v_order.status = 'cancelled' then
    return;
  end if;

  if v_order.status in ('shipped', 'delivered') then
    raise exception 'Cannot cancel an order that is already %', v_order.status;
  end if;

  update public.orders
  set status = 'cancelled', updated_at = now()
  where id = p_order_id;

  for v_oi in
    select variant_id, qty from public.order_items where order_id = p_order_id and variant_id is not null
  loop
    update public.product_variants
    set stock_qty = stock_qty + v_oi.qty, updated_at = now()
    where id = v_oi.variant_id;

    insert into public.stock_movements (variant_id, delta, reason, note, actor_id, order_id)
    values (v_oi.variant_id, v_oi.qty, 'cancel', 'Cancelled ' || v_order.order_number, p_actor_id, p_order_id);
  end loop;
end;
$$;

-- Atomic RPC: admin stock adjustment
create or replace function public.adjust_variant_stock(
  p_variant_id uuid,
  p_delta integer,
  p_reason text default 'adjustment',
  p_note text default '',
  p_actor_id uuid default null
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_new_qty integer;
begin
  if p_delta = 0 then
    raise exception 'Stock adjustment cannot be zero';
  end if;

  update public.product_variants
  set stock_qty = stock_qty + p_delta, updated_at = now()
  where id = p_variant_id and stock_qty + p_delta >= 0
  returning stock_qty into v_new_qty;

  if not found then
    raise exception 'Variant not found or adjustment would make stock negative';
  end if;

  insert into public.stock_movements (variant_id, delta, reason, note, actor_id)
  values (p_variant_id, p_delta, p_reason, coalesce(p_note, ''), p_actor_id);

  return v_new_qty;
end;
$$;

-- Table & function grants for Supabase PostgREST roles
grant usage on schema public to anon, authenticated, service_role;
grant select on public.categories, public.products, public.product_variants to anon, authenticated;
grant select, update on public.profiles to authenticated;
grant select, insert, update, delete on public.addresses, public.carts, public.cart_items to authenticated;
grant select on public.orders, public.order_items to authenticated;
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;

grant execute on function public.is_admin() to anon, authenticated;
revoke execute on function public.place_order(uuid, text, text, text, jsonb, jsonb, integer, integer) from public, anon, authenticated;
revoke execute on function public.cancel_order(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.adjust_variant_stock(uuid, integer, text, text, uuid) from public, anon, authenticated;
grant execute on function public.place_order(uuid, text, text, text, jsonb, jsonb, integer, integer) to service_role;
grant execute on function public.cancel_order(uuid, uuid) to service_role;
grant execute on function public.adjust_variant_stock(uuid, integer, text, text, uuid) to service_role;
