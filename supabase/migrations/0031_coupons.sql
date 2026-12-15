-- 0031_coupons.sql
-- Coupon codes: the head admin creates them (percent off, optional limit, end
-- date and emails), students enter them on a course page. A code that brings
-- the price to 0 unlocks the course at once, through the same create_order +
-- fulfil_order path as a payment (method 'coupon'), with no referral reward
-- because nothing was paid.

alter table public.coupons add column emails text[]; -- null = anyone
alter table public.orders drop constraint orders_method_check;
alter table public.orders add constraint orders_method_check
  check (method in ('gcash','maya','qrph','bank','coupon'));

-- Wrong-code guesses, so codes cannot be found by trying many.
create table public.coupon_tries (
  user_id    uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now()
);
create index coupon_tries_user_idx on public.coupon_tries (user_id, created_at);
alter table public.coupon_tries enable row level security;
revoke all on public.coupon_tries from public, anon, authenticated;

-- create_order from 0020 with: method 'coupon', the email limit, total 0.
create or replace function public.create_order(
  p_uid            uuid,
  p_product_id     uuid,
  p_method         text,
  p_coupon_code    text,
  p_ref_code       text,
  p_terms_accepted boolean
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_buyer      public.profiles;
  v_product    public.products;
  v_coupon     public.coupons;
  v_referrer   public.profiles;
  v_ref_id     uuid;
  v_discount   integer := 0;
  v_access_exp timestamptz;
  v_expires    timestamptz;
  v_open       record;
  v_order      public.orders;
begin
  if not coalesce(p_terms_accepted, false) then
    raise exception 'TERMS_REQUIRED';
  end if;
  if p_method is null or p_method not in ('gcash','maya','qrph','bank','coupon') then
    raise exception 'METHOD_INVALID';
  end if;

  -- Locking the buyer serialises double clicks from one account.
  select * into v_buyer from public.profiles where id = p_uid for update;
  if not found then
    raise exception 'PROFILE_NOT_FOUND';
  end if;
  if v_buyer.signup_completed_at is null then
    raise exception 'SIGNUP_INCOMPLETE';
  end if;

  select * into v_product from public.products where id = p_product_id and status = 'published';
  if not found then
    raise exception 'PRODUCT_NOT_FOUND';
  end if;
  if v_product.type = 'free' then
    raise exception 'PRODUCT_IS_FREE';
  end if;

  perform public.end_lapsed_enrollments(p_uid, p_product_id);
  if exists (select 1 from public.enrollments
              where user_id = p_uid and product_id = p_product_id and status = 'active') then
    raise exception 'ALREADY_OWNED';
  end if;

  if v_product.access_mode = 'exam_date' then
    v_access_exp := public.exam_date_ts();
    if v_access_exp is null or v_access_exp <= now() then
      raise exception 'EXAM_DATE_NOT_SET';
    end if;
  end if;

  -- An abandoned checkout for the same product gives its coupon back.
  for v_open in
    select id from public.orders
     where user_id = p_uid and product_id = p_product_id
       and status in ('created','awaiting_payment','awaiting_proof')
     for update
  loop
    update public.orders set status = 'expired' where id = v_open.id;
    perform public.release_coupon(v_open.id);
  end loop;

  if nullif(btrim(coalesce(p_coupon_code, '')), '') is not null then
    select * into v_coupon from public.coupons
     where code = upper(btrim(p_coupon_code)) for update;
    if not found or not v_coupon.active
       or (v_coupon.starts_at is not null and v_coupon.starts_at > now())
       or (v_coupon.expires_at is not null and v_coupon.expires_at <= now())
       or (v_coupon.emails is not null and not (lower(v_buyer.email) = any (v_coupon.emails))) then
      raise exception 'COUPON_INVALID';
    end if;
    if v_coupon.product_ids is not null and not (p_product_id = any (v_coupon.product_ids)) then
      raise exception 'COUPON_NOT_APPLICABLE';
    end if;
    -- Percent discounts round to the nearest peso (10% of 49 = 5).
    v_discount := case v_coupon.type
                    when 'percent' then round(v_product.price_php * v_coupon.value / 100.0)::integer
                    else v_coupon.value end;
    -- A payment needs at least 1 peso left; the 'coupon' method needs exactly 0.
    if p_method = 'coupon' then
      v_discount := least(v_discount, v_product.price_php);
      if v_product.price_php - v_discount > 0 then
        raise exception 'COUPON_NOT_FREE';
      end if;
    elsif v_product.price_php - v_discount < 1 then
      raise exception 'COUPON_TOTAL_TOO_LOW';
    end if;
    update public.coupons set reserved_count = reserved_count + 1
     where id = v_coupon.id
       and (usage_limit is null or used_count + reserved_count < usage_limit);
    if not found then
      raise exception 'COUPON_UNAVAILABLE';
    end if;
  end if;

  if p_method = 'coupon' and v_coupon.id is null then
    raise exception 'COUPON_INVALID';
  end if;

  -- Referrer: the one bound at signup wins over a first-touch code. Self,
  -- same email and same mobile are dropped silently.
  v_ref_id := v_buyer.referred_by_user_id;
  if v_ref_id is null and nullif(btrim(coalesce(p_ref_code, '')), '') is not null then
    select id into v_ref_id from public.profiles where ref_code = upper(btrim(p_ref_code));
  end if;
  if v_ref_id is not null then
    select * into v_referrer from public.profiles where id = v_ref_id;
    if v_referrer.id = p_uid
       or lower(v_referrer.email) = lower(v_buyer.email)
       or (v_referrer.mobile is not null and v_referrer.mobile = v_buyer.mobile) then
      v_ref_id := null;
    end if;
  end if;

  v_expires := now() + case when p_method = 'bank'
                            then public.setting_int('order_ttl_bank_h', 48) * interval '1 hour'
                            else public.setting_int('order_ttl_online_min', 60) * interval '1 minute' end;

  insert into public.orders
    (user_id, product_id, status, price_php, discount_php, coupon_id, total_php,
     referrer_user_id, ref_code, access_snapshot, method, expires_at, terms_accepted_at)
  values
    (p_uid, p_product_id,
     case when p_method = 'bank' then 'awaiting_proof' else 'created' end,
     v_product.price_php, v_discount, v_coupon.id, v_product.price_php - v_discount,
     v_ref_id, nullif(upper(btrim(coalesce(p_ref_code, ''))), ''),
     jsonb_build_object('type', v_product.type, 'title', v_product.title,
                        'subject', v_product.subject, 'access_mode', v_product.access_mode,
                        'attempts', v_product.attempts_per_purchase, 'expires_at', v_access_exp),
     p_method, v_expires, now())
  returning * into v_order;

  if v_coupon.id is not null then
    insert into public.coupon_reservations (order_id, coupon_id) values (v_order.id, v_coupon.id);
  end if;

  return jsonb_build_object(
    'order_id', v_order.id, 'order_no', v_order.order_no, 'status', v_order.status,
    'price_php', v_order.price_php, 'discount_php', v_order.discount_php,
    'total_php', v_order.total_php, 'coupon_code', v_coupon.code,
    'expires_at', v_order.expires_at, 'product_title', v_product.title,
    'referred', v_ref_id is not null);
end $$;

-- ---------------------------------------------------------------------------
-- Students
-- ---------------------------------------------------------------------------
-- Count a try; false once there were 20 in the last hour. Its own call, so a
-- refusal afterwards cannot roll the count back.
create or replace function public.coupon_try(p_uid uuid) returns boolean
language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
  perform 1 from public.profiles where id = p_uid for update;
  if not found then raise exception 'PROFILE_NOT_FOUND'; end if;
  delete from public.coupon_tries where user_id = p_uid and created_at < now() - interval '1 hour';
  if (select count(*) from public.coupon_tries where user_id = p_uid) >= 20 then return false; end if;
  insert into public.coupon_tries (user_id) values (p_uid);
  return true;
end $$;

-- What the code would do to the price. Reserves nothing.
create or replace function public.coupon_quote(p_uid uuid, p_product_id uuid, p_code text) returns jsonb
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
declare
  v_p public.products;
  v_c public.coupons;
  v_d integer;
begin
  select * into v_p from public.products where id = p_product_id and status = 'published' and type <> 'free';
  if not found then raise exception 'PRODUCT_NOT_FOUND'; end if;
  select * into v_c from public.coupons where code = upper(btrim(coalesce(p_code, '')));
  if not found or not v_c.active
     or (v_c.starts_at is not null and v_c.starts_at > now())
     or (v_c.expires_at is not null and v_c.expires_at <= now())
     or (v_c.emails is not null and not exists (
           select 1 from public.profiles where id = p_uid and lower(email) = any (v_c.emails))) then
    raise exception 'COUPON_INVALID';
  end if;
  if v_c.product_ids is not null and not (p_product_id = any (v_c.product_ids)) then
    raise exception 'COUPON_NOT_APPLICABLE';
  end if;
  if v_c.usage_limit is not null and v_c.used_count + v_c.reserved_count >= v_c.usage_limit then
    raise exception 'COUPON_UNAVAILABLE';
  end if;
  v_d := least(v_p.price_php, case v_c.type
           when 'percent' then round(v_p.price_php * v_c.value / 100.0)::integer else v_c.value end);
  return jsonb_build_object('code', v_c.code, 'price_php', v_p.price_php, 'discount_php', v_d,
                            'total_php', v_p.price_php - v_d);
end $$;

-- Unlock a course with a code that makes it free. One transaction.
create or replace function public.redeem_coupon(
  p_uid uuid, p_product_id uuid, p_code text, p_terms_accepted boolean
) returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare v_order jsonb;
begin
  v_order := public.create_order(p_uid, p_product_id, 'coupon', p_code, null, p_terms_accepted);
  perform public.fulfil_order((v_order->>'order_id')::uuid, null, null);
  return jsonb_build_object('order_no', v_order->>'order_no');
end $$;

-- ---------------------------------------------------------------------------
-- Head admin
-- ---------------------------------------------------------------------------
create or replace function public.admin_coupons_list(p_admin uuid) returns jsonb
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
begin
  perform public.admin_require_owner(p_admin);
  return coalesce((select jsonb_agg(jsonb_build_object(
    'id', c.id, 'code', c.code, 'percent', case when c.type = 'percent' then c.value end,
    'fixed', case when c.type = 'fixed' then c.value end,
    'usage_limit', c.usage_limit, 'used', c.used_count, 'reserved', c.reserved_count,
    'expires_on', to_char(c.expires_at at time zone 'Asia/Manila' - interval '1 second', 'YYYY-MM-DD'),
    'emails', coalesce(to_jsonb(c.emails), '[]'::jsonb), 'active', c.active, 'created_at', c.created_at,
    'deletable', not exists (select 1 from public.orders o where o.coupon_id = c.id),
    'status', case when not c.active then 'off'
                   when c.expires_at <= now() then 'ended'
                   when c.used_count >= c.usage_limit then 'used_up'
                   else 'on' end)
    order by c.created_at desc) from public.coupons c), '[]'::jsonb);
end $$;

-- p_data: code (new only), percent, usage_limit, expires_on (last valid day, Manila), emails[]
create or replace function public.admin_coupon_save(p_admin uuid, p_id uuid, p_data jsonb) returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_code    text := upper(btrim(coalesce(p_data->>'code', '')));
  v_pct     integer;
  v_limit   integer;
  v_expires timestamptz;
  v_emails  text[];
  v_row     public.coupons;
begin
  perform public.admin_require_owner(p_admin);
  if coalesce(p_data->>'percent', '') !~ '^[0-9]{1,3}$' or (p_data->>'percent')::integer not between 1 and 100 then
    raise exception 'COUPON_PERCENT';
  end if;
  v_pct := (p_data->>'percent')::integer;
  if nullif(p_data->>'usage_limit', '') is not null then
    if p_data->>'usage_limit' !~ '^[0-9]{1,6}$' or (p_data->>'usage_limit')::integer < 1 then
      raise exception 'COUPON_LIMIT';
    end if;
    v_limit := (p_data->>'usage_limit')::integer;
  end if;
  if nullif(p_data->>'expires_on', '') is not null then
    begin
      v_expires := ((p_data->>'expires_on')::date + 1)::timestamp at time zone 'Asia/Manila';
    exception when others then raise exception 'COUPON_DATE';
    end;
    if v_expires <= now() then raise exception 'COUPON_DATE'; end if;
  end if;
  select array_agg(distinct lower(btrim(x))) into v_emails
    from jsonb_array_elements_text(case when jsonb_typeof(p_data->'emails') = 'array'
                                        then p_data->'emails' else '[]'::jsonb end) x
   where btrim(x) <> '';
  if cardinality(v_emails) > 200
     or exists (select 1 from unnest(v_emails) x where x !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$') then
    raise exception 'EMAIL_INVALID';
  end if;

  if p_id is null then
    if v_code !~ '^[A-Z0-9_-]{3,32}$' then raise exception 'COUPON_CODE'; end if;
    insert into public.coupons (code, type, value, usage_limit, expires_at, emails, created_by)
    values (v_code, 'percent', v_pct, v_limit, v_expires, v_emails, p_admin)
    on conflict (code) do nothing
    returning * into v_row;
    if not found then raise exception 'COUPON_EXISTS'; end if;
  else
    -- Orders keep their own discount, so changing a code never changes the past.
    update public.coupons
       set type = 'percent', value = v_pct, usage_limit = v_limit, expires_at = v_expires, emails = v_emails
     where id = p_id
    returning * into v_row;
    if not found then raise exception 'COUPON_NOT_FOUND'; end if;
  end if;
  perform public.write_audit(p_admin, 'payments',
    case when p_id is null then 'coupon_created' else 'coupon_changed' end, v_row.code,
    jsonb_build_object('percent', v_pct, 'usage_limit', v_limit, 'expires_at', v_expires,
                       'emails', coalesce(cardinality(v_emails), 0)));
  return jsonb_build_object('id', v_row.id, 'code', v_row.code);
end $$;

create or replace function public.admin_coupon_active(p_admin uuid, p_id uuid, p_active boolean) returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare v_code text;
begin
  perform public.admin_require_owner(p_admin);
  update public.coupons set active = coalesce(p_active, false) where id = p_id returning code into v_code;
  if not found then raise exception 'COUPON_NOT_FOUND'; end if;
  perform public.write_audit(p_admin, 'payments',
    case when p_active then 'coupon_on' else 'coupon_off' end, v_code);
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.admin_coupon_delete(p_admin uuid, p_id uuid) returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare v_code text;
begin
  perform public.admin_require_owner(p_admin);
  select code into v_code from public.coupons where id = p_id for update;
  if not found then raise exception 'COUPON_NOT_FOUND'; end if;
  if exists (select 1 from public.orders where coupon_id = p_id) then raise exception 'COUPON_USED'; end if;
  delete from public.coupons where id = p_id;
  perform public.write_audit(p_admin, 'payments', 'coupon_deleted', v_code);
  return jsonb_build_object('ok', true);
end $$;

revoke execute on function
  public.coupon_try(uuid), public.coupon_quote(uuid, uuid, text),
  public.redeem_coupon(uuid, uuid, text, boolean), public.admin_coupons_list(uuid),
  public.admin_coupon_save(uuid, uuid, jsonb), public.admin_coupon_active(uuid, uuid, boolean),
  public.admin_coupon_delete(uuid, uuid)
  from public, anon, authenticated;
