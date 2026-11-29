-- Milestone M1 Audit Remediation Migration (F1 Checkout Holds + F5 INR Seed Pricing)
-- Idempotent: safe to re-run in Supabase SQL Editor.

-- 1. Orders schema updates for timed checkout holds and IP tracking
alter table public.orders
  add column if not exists hold_expires_at timestamptz;

alter table public.orders
  add column if not exists client_ip text not null default '';

do $$
declare
  v_con record;
begin
  for v_con in
    select conname
    from pg_constraint
    where conrelid = 'public.orders'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) ~* '\mstatus\M'
  loop
    execute format('alter table public.orders drop constraint %I', v_con.conname);
  end loop;
end $$;

alter table public.orders
  add constraint orders_status_check
  check (status in ('pending_payment', 'placed', 'packed', 'shipped', 'delivered', 'cancelled'));

create index if not exists idx_orders_pending_holds
  on public.orders(hold_expires_at)
  where status = 'pending_payment';

create index if not exists idx_orders_email_pending
  on public.orders(lower(customer_email), status)
  where status = 'pending_payment';

create index if not exists idx_orders_ip_pending
  on public.orders(client_ip, status)
  where status = 'pending_payment';

-- 2. Release expired unpaid checkout holds and restore reserved stock
create or replace function public.release_expired_order_holds()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order record;
  v_order_ids uuid[] := '{}'::uuid[];
  v_var record;
begin
  for v_order in
    select id
    from public.orders
    where status = 'pending_payment'
      and hold_expires_at is not null
      and hold_expires_at <= now()
    order by id
    for update
  loop
    v_order_ids := array_append(v_order_ids, v_order.id);
  end loop;

  if coalesce(array_length(v_order_ids, 1), 0) = 0 then
    return 0;
  end if;

  update public.orders
  set status = 'cancelled',
      hold_expires_at = null,
      updated_at = now()
  where id = any(v_order_ids);

  -- Lock and restore product_variants in global ascending variant_id order across the batch
  for v_var in
    select oi.variant_id, sum(oi.qty)::integer as total_qty
    from public.order_items oi
    where oi.order_id = any(v_order_ids)
      and oi.variant_id is not null
    group by oi.variant_id
    order by oi.variant_id
  loop
    update public.product_variants
    set stock_qty = stock_qty + v_var.total_qty,
        updated_at = now()
    where id = v_var.variant_id;
  end loop;

  insert into public.stock_movements (
    variant_id, delta, reason, note, actor_id, order_id
  )
  select
    oi.variant_id,
    oi.qty,
    'cancel',
    'Expired unpaid hold ' || o.order_number,
    null,
    o.id
  from public.order_items oi
  join public.orders o on o.id = oi.order_id
  where oi.order_id = any(v_order_ids)
    and oi.variant_id is not null
  order by oi.variant_id, o.id;

  return array_length(v_order_ids, 1);
end;
$$;

-- 3. Replace 8-arg place_order with 9-arg hold-based place_order
drop function if exists public.place_order(uuid, text, text, text, jsonb, jsonb, integer, integer);

create or replace function public.place_order(
  p_user_id uuid,
  p_email text,
  p_name text,
  p_phone text,
  p_address jsonb,
  p_items jsonb,
  p_free_delivery_paise integer default 49900,
  p_delivery_fee_paise integer default 4900,
  p_client_ip text default ''
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order_id uuid;
  v_order_number text;
  v_hold_expires_at timestamptz := now() + interval '15 minutes';
  v_clean_ip text := coalesce(nullif(trim(p_client_ip), ''), '');
  v_clean_email text := lower(trim(p_email));
  v_email_holds integer := 0;
  v_ip_holds integer := 0;
  v_subtotal integer := 0;
  v_delivery integer := 0;
  v_total integer := 0;
  v_raw record;
  v_item record;
  v_var record;
  v_result_items jsonb := '[]'::jsonb;
begin
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'Cart is empty';
  end if;

  for v_raw in
    select
      (elem ->> 'variant_id')::uuid as variant_id,
      (elem ->> 'qty')::integer as qty
    from jsonb_array_elements(p_items) as elem
  loop
    if v_raw.variant_id is null or v_raw.qty is null or v_raw.qty < 1 or v_raw.qty > 20 then
      raise exception 'Quantity must be between 1 and 20 per line';
    end if;
  end loop;

  perform public.release_expired_order_holds();

  select count(*) into v_email_holds
  from public.orders
  where status = 'pending_payment'
    and hold_expires_at > now()
    and lower(customer_email) = v_clean_email;

  if v_email_holds >= 3 then
    raise exception 'TOO_MANY_HOLDS: Too many pending checkouts for this email. Please wait or confirm an existing order.';
  end if;

  if v_clean_ip <> '' and v_clean_ip <> 'unknown' then
    select count(*) into v_ip_holds
    from public.orders
    where status = 'pending_payment'
      and hold_expires_at > now()
      and client_ip = v_clean_ip;

    if v_ip_holds >= 5 then
      raise exception 'TOO_MANY_HOLDS: Too many pending checkouts from this network. Please wait and try again.';
    end if;
  end if;

  insert into public.orders (
    user_id, customer_email, customer_name, customer_phone,
    shipping_address, status, hold_expires_at, client_ip,
    subtotal_paise, delivery_paise, total_paise
  )
  values (
    p_user_id, trim(p_email), trim(p_name), trim(p_phone),
    p_address, 'pending_payment', v_hold_expires_at, v_clean_ip,
    0, 0, 0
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
    if v_item.qty is null or v_item.qty < 1 or v_item.qty > 20 then
      raise exception 'Quantity must be between 1 and 20 per variant';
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
      v_var.id, -v_item.qty, 'order', 'Hold ' || v_order_number, p_user_id, v_order_id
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

  return jsonb_build_object(
    'order_id', v_order_id,
    'order_number', v_order_number,
    'status', 'pending_payment',
    'hold_expires_at', v_hold_expires_at,
    'subtotal_paise', v_subtotal,
    'delivery_paise', v_delivery,
    'total_paise', v_total,
    'items', v_result_items
  );
end;
$$;

-- 4. Confirm a non-expired pending_payment hold -> placed (never RAISE EXCEPTION after releasing expired hold)
create or replace function public.confirm_order(
  p_order_id uuid,
  p_order_number text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order record;
  v_oi record;
begin
  select * into v_order
  from public.orders
  where id = p_order_id
    and order_number = trim(coalesce(p_order_number, ''))
  for update;

  if not found then
    return jsonb_build_object(
      'ok', false,
      'code', 404,
      'error', 'Order not found.'
    );
  end if;

  if v_order.status <> 'pending_payment' then
    return jsonb_build_object(
      'ok', false,
      'code', 409,
      'error', 'Order is already finalized or cancelled.'
    );
  end if;

  if v_order.hold_expires_at is null or v_order.hold_expires_at <= now() then
    update public.orders
    set status = 'cancelled',
        hold_expires_at = null,
        updated_at = now()
    where id = v_order.id;

    for v_oi in
      select variant_id, qty
      from public.order_items
      where order_id = v_order.id
        and variant_id is not null
      order by variant_id
    loop
      update public.product_variants
      set stock_qty = stock_qty + v_oi.qty,
          updated_at = now()
      where id = v_oi.variant_id;

      insert into public.stock_movements (
        variant_id, delta, reason, note, actor_id, order_id
      ) values (
        v_oi.variant_id, v_oi.qty, 'cancel', 'Expired unpaid hold ' || v_order.order_number, null, v_order.id
      );
    end loop;

    return jsonb_build_object(
      'ok', false,
      'code', 410,
      'error', 'Checkout hold expired. Please place your order again.'
    );
  end if;

  update public.orders
  set status = 'placed',
      hold_expires_at = null,
      updated_at = now()
  where id = v_order.id;

  if v_order.user_id is not null then
    delete from public.cart_items ci
    using public.carts c
    where ci.cart_id = c.id and c.user_id = v_order.user_id;
  end if;

  return jsonb_build_object(
    'ok', true,
    'order_id', v_order.id,
    'order_number', v_order.order_number,
    'status', 'placed',
    'subtotal_paise', v_order.subtotal_paise,
    'delivery_paise', v_order.delivery_paise,
    'total_paise', v_order.total_paise
  );
end;
$$;

-- 5. Update cancel_order to clear hold_expires_at as well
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
  set status = 'cancelled',
      hold_expires_at = null,
      updated_at = now()
  where id = p_order_id;

  for v_oi in
    select variant_id, qty
    from public.order_items
    where order_id = p_order_id
      and variant_id is not null
    order by variant_id
  loop
    update public.product_variants
    set stock_qty = stock_qty + v_oi.qty, updated_at = now()
    where id = v_oi.variant_id;

    insert into public.stock_movements (variant_id, delta, reason, note, actor_id, order_id)
    values (v_oi.variant_id, v_oi.qty, 'cancel', 'Cancelled ' || v_order.order_number, p_actor_id, p_order_id);
  end loop;
end;
$$;

-- 6. Lock down RPC execution to service_role only
revoke execute on function public.release_expired_order_holds() from public, anon, authenticated;
revoke execute on function public.place_order(uuid, text, text, text, jsonb, jsonb, integer, integer, text) from public, anon, authenticated;
revoke execute on function public.confirm_order(uuid, text) from public, anon, authenticated;
grant execute on function public.release_expired_order_holds() to service_role;
grant execute on function public.place_order(uuid, text, text, text, jsonb, jsonb, integer, integer, text) to service_role;
grant execute on function public.confirm_order(uuid, text) to service_role;

-- 7. Idempotently upgrade untouched legacy seed prices to realistic INR paise (preserves admin-modified rows)
update public.product_variants as pv
set price_paise = v.new_price_paise,
    updated_at = now()
from (values
  ('DH-RICE-1KG', 10000, 14500),
  ('DH-RICE-2KG', 19000, 27500),
  ('DH-HONEY-500G', 1290, 42000),
  ('DH-HONEY-1KG', 2400, 79000),
  ('DH-OIL-1L', 980, 32000),
  ('DH-OIL-2L', 1850, 61000),
  ('DH-TURM-200G', 420, 12000),
  ('DH-TURM-500G', 950, 27500),
  ('DH-GHEE-500ML', 1850, 85000),
  ('DH-GHEE-1L', 3500, 162000),
  ('DH-DAL-1KG', 590, 19500),
  ('DH-DAL-2KG', 1120, 37500),
  ('DH-TEA-100G', 840, 24000),
  ('DH-TEA-250G', 1950, 56000),
  ('DH-ALM-500G', 1120, 48000),
  ('DH-ALM-1KG', 2100, 92000),
  ('DH-JAG-500G', 360, 9500),
  ('DH-JAG-1KG', 680, 17500),
  ('DH-SPIN-250G', 250, 6000),
  ('DH-SPIN-500G', 480, 11000),
  ('DH-PEP-100G', 550, 18000),
  ('DH-PEP-250G', 1280, 42000)
) as v(sku, old_price_paise, new_price_paise)
where pv.sku = v.sku
  and pv.price_paise = v.old_price_paise;
