-- 0035_paymongo_webhook.sql
-- The PayMongo webhook claims each event before acting on it.
--
-- record_payment_event (0020) answers false for any event seen before, so a
-- delivery that failed half-way (database timeout after the insert) would be
-- skipped on PayMongo's retry and the course would never unlock.
-- claim_payment_event also says yes to an event that was stored but never
-- finished; apply_payment_paid is idempotent, so doing it twice is safe.
--
-- The order is found by the checkout session id create-payment stored
-- (orders.provider_ref), and only then by the order id in the event metadata.

create or replace function public.claim_payment_event(
  p_event_id text, p_type text, p_payload jsonb, p_session_id text, p_order_id uuid
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_order uuid;
  v_done  timestamptz;
begin
  if nullif(btrim(coalesce(p_event_id, '')), '') is null then
    raise exception 'EVENT_ID_REQUIRED';
  end if;
  select id into v_order from public.orders
   where provider_ref = nullif(btrim(coalesce(p_session_id, '')), '');
  if v_order is null and p_order_id is not null then
    select id into v_order from public.orders where id = p_order_id;
  end if;

  insert into public.payment_events (provider_event_id, type, payload, order_id)
  values (p_event_id, left(coalesce(p_type, ''), 100), coalesce(p_payload, '{}'::jsonb), v_order)
  on conflict (provider_event_id) do nothing;
  if found then
    return jsonb_build_object('claim', true, 'order_id', v_order);
  end if;

  select processed_at into v_done from public.payment_events
   where provider_event_id = p_event_id for update;
  return jsonb_build_object('claim', v_done is null, 'order_id', v_order);
end $$;

revoke execute on function public.claim_payment_event(text, text, jsonb, text, uuid)
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Opening online payment
-- ---------------------------------------------------------------------------
-- payments_open (display-safe, so buy buttons can read it) is 'false' until
-- the head admin opens sales in Admin → Website. While it is closed, and
-- whenever create-payment holds a TEST key (PayMongo's test page lets anyone
-- press "Authorize" without paying), only admins may start a payment.
insert into public.settings (key, value, display_safe) values ('payments_open', 'false', true)
on conflict (key) do nothing;

create or replace function public.payment_gate(p_uid uuid, p_test_key boolean) returns void
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
declare v_admin boolean := coalesce((public.admin_gate(p_uid)->>'admin')::boolean, false);
begin
  if v_admin then return; end if;
  if p_test_key then raise exception 'PAYMENTS_TEST_ONLY'; end if;
  if coalesce((select value from public.settings where key = 'payments_open'), 'false') <> 'true' then
    raise exception 'PAYMENTS_CLOSED';
  end if;
end $$;

-- admin_site_setting from 0029, plus payments_open (head admin only).
create or replace function public.admin_site_setting(p_admin uuid, p_key text, p_value text) returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_old text;
  v_val text := btrim(coalesce(p_value, ''));
begin
  if p_key is null or p_key not in ('announcement_banner','contact_email','payments_open') then raise exception 'SETTING_INVALID'; end if;
  if p_key = 'contact_email' and v_val !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then raise exception 'EMAIL_INVALID'; end if;
  if p_key = 'payments_open' then
    perform public.admin_require_owner(p_admin);
    if v_val not in ('true','false') then raise exception 'SETTING_INVALID'; end if;
  end if;
  if char_length(v_val) > 200 then raise exception 'TEXT_TOO_LONG'; end if;
  select value into v_old from public.settings where key = p_key for update;
  if v_old is distinct from v_val then
    update public.settings set value = v_val, updated_at = now() where key = p_key;
    perform public.write_audit(p_admin, 'settings', 'setting_changed', p_key, jsonb_build_object('from', v_old, 'to', v_val));
  end if;
  return jsonb_build_object('ok', true);
end $$;

revoke execute on function public.payment_gate(uuid, boolean), public.admin_site_setting(uuid, text, text)
  from public, anon, authenticated;
