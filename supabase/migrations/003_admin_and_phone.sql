-- Migration 003: Phone E.164 validation, duplicate profile prevention, and signup phone support.

-- Normalize any legacy Indian/international profile phone values before adding CHECK constraint;
-- clear unparseable legacy values to '' so users are prompted cleanly on next sign-in.
update public.profiles
set phone = case
  when btrim(phone) = '' then ''
  when regexp_replace(phone, '[\s\-().]', '', 'g') ~ '^\+91[6-9][0-9]{9}$'
    then regexp_replace(phone, '[\s\-().]', '', 'g')
  when regexp_replace(phone, '[\s\-().]', '', 'g') ~ '^91[6-9][0-9]{9}$'
    then '+' || regexp_replace(phone, '[\s\-().]', '', 'g')
  when regexp_replace(phone, '[\s\-().]', '', 'g') ~ '^0[6-9][0-9]{9}$'
    then '+91' || substr(regexp_replace(phone, '[\s\-().]', '', 'g'), 2)
  when regexp_replace(phone, '[\s\-().]', '', 'g') ~ '^[6-9][0-9]{9}$'
    then '+91' || regexp_replace(phone, '[\s\-().]', '', 'g')
  when left(regexp_replace(phone, '[\s\-().]', '', 'g'), 3) <> '+91'
       and regexp_replace(phone, '[\s\-().]', '', 'g') ~ '^\+[1-9][0-9]{6,14}$'
    then regexp_replace(phone, '[\s\-().]', '', 'g')
  else ''
end;

alter table public.profiles drop constraint if exists profiles_phone_e164_chk;
alter table public.profiles add constraint profiles_phone_e164_chk check (
  phone = ''
  or phone ~ '^\+91[6-9][0-9]{9}$'
  or (left(phone, 3) <> '+91' and phone ~ '^\+[1-9][0-9]{6,14}$')
);

create unique index if not exists idx_profiles_email_lower
  on public.profiles (lower(email));

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_raw_phone text;
  v_compact text;
  v_phone text := '';
begin
  v_raw_phone := coalesce(new.raw_user_meta_data ->> 'phone', '');
  v_compact := regexp_replace(btrim(v_raw_phone), '[\s\-().]', '', 'g');

  if v_compact ~ '^\+91[6-9][0-9]{9}$' then
    v_phone := v_compact;
  elsif v_compact ~ '^91[6-9][0-9]{9}$' then
    v_phone := '+' || v_compact;
  elsif v_compact ~ '^0[6-9][0-9]{9}$' then
    v_phone := '+91' || substr(v_compact, 2);
  elsif v_compact ~ '^[6-9][0-9]{9}$' then
    v_phone := '+91' || v_compact;
  elsif left(v_compact, 3) <> '+91' and v_compact ~ '^\+[1-9][0-9]{6,14}$' then
    v_phone := v_compact;
  end if;

  insert into public.profiles (id, email, full_name, phone)
  values (
    new.id,
    coalesce(new.email, ''),
    coalesce(new.raw_user_meta_data ->> 'full_name', ''),
    v_phone
  )
  on conflict (id) do update
    set email = excluded.email,
        full_name = case when excluded.full_name <> '' then excluded.full_name else public.profiles.full_name end,
        phone = case when excluded.phone <> '' then excluded.phone else public.profiles.phone end;
  return new;
end;
$$;

alter table public.profiles enable row level security;
