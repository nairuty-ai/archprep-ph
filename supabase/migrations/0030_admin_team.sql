-- 0030_admin_team.sql
-- Admins sign in with email + password on /admin, separate from the student
-- email link. One head admin (role 'owner') adds people with a temporary
-- password, which must be changed before the portal opens. Passwords live only
-- in Supabase Auth, hashed; nothing here stores one.
--
-- The first owner is set by hand, once, outside the repo:
--   update public.admins set role = 'owner' where email = '...';

alter table public.admins
  add column role            text not null default 'admin' check (role in ('owner','admin')),
  add column must_change     boolean not null default true,
  add column password_set_at timestamptz;
create unique index admins_one_owner_key on public.admins (role) where role = 'owner';

-- What the admin gate needs to know about one verified user.
create or replace function public.admin_gate(p_uid uuid) returns jsonb
language sql stable security definer
set search_path = public, pg_temp
as $$
  select coalesce((
    select jsonb_build_object('admin', true, 'role', a.role, 'email', a.email,
                              'must_change', a.must_change, 'ready', a.password_set_at is not null)
      from public.profiles p join public.admins a on a.email = lower(btrim(p.email))
     where p.id = p_uid), '{"admin": false}'::jsonb);
$$;

create or replace function public.admin_require_owner(p_admin uuid) returns void
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
begin
  if (public.admin_gate(p_admin)->>'role') is distinct from 'owner' then
    raise exception 'OWNER_ONLY';
  end if;
end $$;

create or replace function public.admin_team_list(p_admin uuid) returns jsonb
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
begin
  perform public.admin_require_owner(p_admin);
  return (select jsonb_agg(jsonb_build_object('email', a.email, 'role', a.role, 'created_at', a.created_at,
            'status', case when a.password_set_at is null then 'no_password'
                           when a.must_change then 'temporary' else 'ready' end)
            order by a.role = 'owner' desc, a.created_at, a.email)
            from public.admins a);
end $$;

-- Sign a user out everywhere (or everywhere but one session).
create or replace function public.admin_end_sessions(p_uid uuid, p_keep uuid default null) returns void
language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
  if to_regclass('auth.sessions') is null then return; end if; -- bare test database
  delete from auth.sessions where user_id = p_uid and (p_keep is null or id <> p_keep);
end $$;

-- Step 1 of adding an admin or giving a new temporary password: the row first
-- (blocked by must_change), then the Edge Function sets the password.
-- Returns the Auth user to update, or null when one has to be created.
create or replace function public.admin_team_prepare(p_admin uuid, p_email text, p_new boolean) returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_row   public.admins;
  v_uid   uuid;
begin
  perform public.admin_require_owner(p_admin);
  if v_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' or char_length(v_email) > 254 then
    raise exception 'EMAIL_INVALID';
  end if;
  select * into v_row from public.admins where email = v_email for update;
  if p_new and found then raise exception 'ALREADY_ADMIN'; end if;
  if not p_new and not found then raise exception 'ADMIN_NOT_FOUND'; end if;
  if v_row.role = 'owner' then raise exception 'OWNER_PROTECTED'; end if;
  if p_new then
    insert into public.admins (email, added_by) values (v_email, p_admin);
  else
    update public.admins set must_change = true, password_set_at = null where email = v_email;
  end if;
  select id into v_uid from auth.users where lower(email) = v_email;
  perform public.write_audit(p_admin, 'access',
    case when p_new then 'admin_added' else 'admin_password_reset' end, v_email);
  return jsonb_build_object('email', v_email, 'uid', v_uid);
end $$;

-- Step 2: the password is set.
create or replace function public.admin_team_activate(p_admin uuid, p_email text) returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare v_uid uuid;
begin
  perform public.admin_require_owner(p_admin);
  update public.admins set password_set_at = now(), must_change = true
   where email = lower(btrim(p_email)) and role <> 'owner';
  if not found then raise exception 'ADMIN_NOT_FOUND'; end if;
  select id into v_uid from auth.users where lower(email) = lower(btrim(p_email));
  perform public.admin_end_sessions(v_uid);
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.admin_team_remove(p_admin uuid, p_email text) returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_role  text;
begin
  perform public.admin_require_owner(p_admin);
  select role into v_role from public.admins where email = v_email for update;
  if not found then raise exception 'ADMIN_NOT_FOUND'; end if;
  if v_role = 'owner' then raise exception 'OWNER_PROTECTED'; end if;
  delete from public.admins where email = v_email;
  perform public.admin_end_sessions((select id from auth.users where lower(email) = v_email));
  perform public.write_audit(p_admin, 'access', 'admin_removed', v_email);
  return jsonb_build_object('ok', true);
end $$;

-- The admin chose their own password (the Edge Function checked the old one).
create or replace function public.admin_password_changed(p_uid uuid, p_session uuid) returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare v_email text := public.admin_gate(p_uid)->>'email';
begin
  if v_email is null then raise exception 'ADMIN_NOT_FOUND'; end if;
  update public.admins set must_change = false, password_set_at = now() where email = v_email;
  perform public.admin_end_sessions(p_uid, p_session);
  perform public.write_audit(p_uid, 'access', 'admin_password_changed', v_email);
  return jsonb_build_object('ok', true);
end $$;

revoke execute on function
  public.admin_gate(uuid), public.admin_require_owner(uuid), public.admin_team_list(uuid),
  public.admin_end_sessions(uuid, uuid), public.admin_team_prepare(uuid, text, boolean),
  public.admin_team_activate(uuid, text), public.admin_team_remove(uuid, text),
  public.admin_password_changed(uuid, uuid)
  from public, anon, authenticated;

-- The student site no longer links to the portal.
drop function public.am_i_admin();
