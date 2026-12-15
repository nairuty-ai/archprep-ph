-- 0032_material_reader.sql
-- Reviewers are HTML, split into pages at upload and read one page at a time.
-- Clients cannot read these tables: material_page() checks login, access,
-- acceptance of the notice and a speed limit for every single page, and the
-- Edge Function adds the reader's name, email and copy ID before sending it.

create table public.material_versions (
  id         uuid primary key default gen_random_uuid(),
  product_id uuid not null references public.products(id) on delete cascade,
  status     text not null default 'uploading' check (status in ('uploading','ready')),
  file_name  text not null default '',
  css        text not null default '',
  page_count integer not null check (page_count between 1 and 1000),
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);
create index material_versions_product_idx on public.material_versions (product_id, created_at desc);

create table public.material_pages (
  version_id uuid not null references public.material_versions(id) on delete cascade,
  n          integer not null check (n >= 1),
  title      text not null default '',
  html       text not null,
  notes      text not null default '',
  w          integer not null check (w between 200 and 6000),
  h          integer not null check (h between 100 and 60000),
  primary key (version_id, n)
);

alter table public.products
  add column material_version    uuid references public.material_versions(id) on delete set null,
  add column material_free_pages integer not null default 5 check (material_free_pages between 0 and 50);

grant select (material_free_pages) on public.products to anon, authenticated;

-- One row per student and course: the traceable copy.
create table public.material_copies (
  copy_id     text primary key check (copy_id ~ '^AP-[0-9A-F]{4}-[0-9A-F]{4}$'),
  user_id     uuid not null references public.profiles(id) on delete cascade,
  product_id  uuid not null references public.products(id) on delete cascade,
  accepted_at timestamptz,
  created_at  timestamptz not null default now(),
  unique (user_id, product_id)
);

-- Speed limit only; rows older than an hour are dropped.
create table public.material_reads (
  user_id uuid not null references public.profiles(id) on delete cascade,
  at      timestamptz not null default now()
);
create index material_reads_user_idx on public.material_reads (user_id, at);

alter table public.material_versions enable row level security;
alter table public.material_pages    enable row level security;
alter table public.material_copies   enable row level security;
alter table public.material_reads    enable row level security;
revoke all on public.material_versions, public.material_pages, public.material_copies, public.material_reads
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Students
-- ---------------------------------------------------------------------------
create or replace function public.material_access(p_uid uuid, p_product_id uuid) returns text
language sql stable security definer
set search_path = public, pg_temp
as $$
  select case
    when exists (select 1 from public.enrollments e
                  where e.user_id = p_uid and e.product_id = p.id and e.status = 'active'
                    and (e.expires_at is null or e.expires_at > now())) then 'full'
    when p.status = 'published' and p.material_free_pages > 0 then 'preview'
    else 'none' end
    from public.products p where p.id = p_product_id;
$$;

create or replace function public.material_open(p_uid uuid, p_slug text) returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_p      public.products;
  v_u      public.profiles;
  v_c      public.material_copies;
  v_access text;
begin
  select * into v_u from public.profiles where id = p_uid;
  if not found then raise exception 'PROFILE_NOT_FOUND'; end if;
  if v_u.signup_completed_at is null then raise exception 'SIGNUP_INCOMPLETE'; end if;
  select * into v_p from public.products where slug = p_slug and type = 'material';
  v_access := public.material_access(p_uid, v_p.id);
  if v_p.id is null or v_p.material_version is null or coalesce(v_access, 'none') = 'none' then
    raise exception 'MATERIAL_NOT_FOUND';
  end if;

  select * into v_c from public.material_copies where user_id = p_uid and product_id = v_p.id;
  while v_c.copy_id is null loop
    insert into public.material_copies (copy_id, user_id, product_id)
    select 'AP-' || left(x, 4) || '-' || substr(x, 5, 4), p_uid, v_p.id
      from (select upper(replace(gen_random_uuid()::text, '-', '')) as x) r
    on conflict do nothing;
    select * into v_c from public.material_copies where user_id = p_uid and product_id = v_p.id;
  end loop;

  return jsonb_build_object(
    'product_id', v_p.id, 'title', v_p.title, 'slug', v_p.slug, 'price_php', v_p.price_php,
    'access', v_access, 'free_pages', v_p.material_free_pages, 'version', v_p.material_version,
    'copy_id', v_c.copy_id, 'accepted', v_c.accepted_at is not null,
    'name', v_u.display_name, 'email', v_u.email,
    'pages', (select jsonb_agg(m.title order by m.n) from public.material_pages m where m.version_id = v_p.material_version));
end $$;

create or replace function public.material_accept(p_uid uuid, p_product_id uuid) returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
  update public.material_copies set accepted_at = coalesce(accepted_at, now())
   where user_id = p_uid and product_id = p_product_id;
  if not found then raise exception 'MATERIAL_NOT_FOUND'; end if;
  return jsonb_build_object('ok', true);
end $$;

-- One page. 60 a minute and 400 an hour are far above reading speed.
-- Returns {"limited": true} instead of raising, so nothing is rolled back.
create or replace function public.material_page(p_uid uuid, p_product_id uuid, p_n integer) returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_p      public.products;
  v_u      public.profiles;
  v_c      public.material_copies;
  v_m      public.material_pages;
  v_access text;
begin
  select * into v_u from public.profiles where id = p_uid for update;
  select * into v_p from public.products where id = p_product_id and type = 'material';
  v_access := public.material_access(p_uid, v_p.id);
  select * into v_c from public.material_copies where user_id = p_uid and product_id = v_p.id;
  if v_c.copy_id is null or coalesce(v_access, 'none') = 'none' then raise exception 'MATERIAL_NOT_FOUND'; end if;
  if v_access = 'preview' and p_n > v_p.material_free_pages then raise exception 'NO_ACCESS'; end if;
  if p_n > 1 and v_c.accepted_at is null then raise exception 'NOTICE_REQUIRED'; end if;
  select * into v_m from public.material_pages where version_id = v_p.material_version and n = p_n;
  if not found then raise exception 'PAGE_NOT_FOUND'; end if;

  delete from public.material_reads where user_id = p_uid and at < now() - interval '1 hour';
  if (select count(*) >= 400 or count(*) filter (where at > now() - interval '1 minute') >= 60
        from public.material_reads where user_id = p_uid) then
    if not exists (select 1 from public.audit_log where action = 'material_speed_limit'
                    and target = v_c.copy_id and at > now() - interval '1 hour') then
      perform public.write_audit(null, 'access', 'material_speed_limit', v_c.copy_id,
        jsonb_build_object('email', v_u.email, 'course', v_p.slug));
    end if;
    return jsonb_build_object('limited', true);
  end if;
  insert into public.material_reads (user_id) values (p_uid);

  return jsonb_build_object('n', v_m.n, 'title', v_m.title, 'html', v_m.html, 'notes', v_m.notes, 'w', v_m.w, 'h', v_m.h,
    'css', (select css from public.material_versions where id = v_m.version_id),
    'name', v_u.display_name, 'email', v_u.email, 'copy_id', v_c.copy_id);
end $$;

-- ---------------------------------------------------------------------------
-- Admins (the Edge Function has checked the admin gate)
-- ---------------------------------------------------------------------------
create or replace function public.admin_material_start(
  p_admin uuid, p_course uuid, p_file text, p_css text, p_count integer
) returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare v_id uuid;
begin
  if not exists (select 1 from public.products where id = p_course and type = 'material' and slug <> 'ale-cheat-sheet') then
    raise exception 'COURSE_NOT_FOUND';
  end if;
  if p_count is null or p_count not between 1 and 1000 then raise exception 'MATERIAL_PAGES'; end if;
  if char_length(coalesce(p_css, '')) > 2000000 then raise exception 'MATERIAL_TOO_BIG'; end if;
  delete from public.material_versions where product_id = p_course and status = 'uploading';
  insert into public.material_versions (product_id, file_name, css, page_count, created_by)
  values (p_course, left(coalesce(p_file, ''), 200), coalesce(p_css, ''), p_count, p_admin) returning id into v_id;
  return jsonb_build_object('version', v_id);
end $$;

create or replace function public.admin_material_put(p_version uuid, p_pages jsonb) returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
  perform 1 from public.material_versions where id = p_version and status = 'uploading' for update;
  if not found then raise exception 'MATERIAL_NOT_FOUND'; end if;
  insert into public.material_pages (version_id, n, title, html, notes, w, h)
  select p_version, (x->>'n')::integer, left(coalesce(x->>'title', ''), 200), x->>'html',
         left(coalesce(x->>'notes', ''), 20000), (x->>'w')::integer, (x->>'h')::integer
    from jsonb_array_elements(p_pages) x
  on conflict (version_id, n) do update
     set title = excluded.title, html = excluded.html, notes = excluded.notes, w = excluded.w, h = excluded.h;
  if (select sum(octet_length(html)) from public.material_pages where version_id = p_version) > 15 * 1024 * 1024 then
    raise exception 'MATERIAL_TOO_BIG';
  end if;
  return jsonb_build_object('ok', true);
end $$;

-- Switch students to the new version in one step; keep the last three.
create or replace function public.admin_material_finish(p_admin uuid, p_version uuid) returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_v public.material_versions;
  v_slug text;
begin
  select * into v_v from public.material_versions where id = p_version and status = 'uploading' for update;
  if not found then raise exception 'MATERIAL_NOT_FOUND'; end if;
  if (select count(*) <> v_v.page_count or max(n) <> v_v.page_count from public.material_pages where version_id = p_version) then
    raise exception 'MATERIAL_INCOMPLETE';
  end if;
  update public.material_versions set status = 'ready' where id = p_version;
  -- material_path also marks the course as having its file (0029).
  update public.products set material_version = p_version, material_pages = v_v.page_count,
         material_path = 'html/' || p_version where id = v_v.product_id returning slug into v_slug;
  delete from public.material_versions where product_id = v_v.product_id and status = 'ready' and id not in
    (select id from public.material_versions where product_id = v_v.product_id and status = 'ready'
      order by created_at desc limit 3) and id <> p_version;
  perform public.write_audit(p_admin, 'courses', 'material_uploaded', v_slug,
    jsonb_build_object('pages', v_v.page_count, 'file', v_v.file_name));
  return jsonb_build_object('pages', v_v.page_count);
end $$;

create or replace function public.admin_material_info(p_course uuid) returns jsonb
language sql stable security definer
set search_path = public, pg_temp
as $$
  select jsonb_build_object('free_pages', p.material_free_pages, 'current', p.material_version,
    'versions', coalesce((select jsonb_agg(jsonb_build_object('id', v.id, 'file', v.file_name,
        'pages', v.page_count, 'created_at', v.created_at) order by v.created_at desc)
      from public.material_versions v where v.product_id = p.id and v.status = 'ready'), '[]'::jsonb))
    from public.products p where p.id = p_course;
$$;

create or replace function public.admin_material_set(p_admin uuid, p_course uuid, p_free integer, p_version uuid) returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare v_slug text;
begin
  if p_free is not null then
    if p_free not between 0 and 50 then raise exception 'FREE_PAGES'; end if;
    update public.products set material_free_pages = p_free where id = p_course and type = 'material' returning slug into v_slug;
    if not found then raise exception 'COURSE_NOT_FOUND'; end if;
  end if;
  if p_version is not null then
    update public.products p set material_version = v.id, material_pages = v.page_count, material_path = 'html/' || v.id
      from public.material_versions v
     where v.id = p_version and v.product_id = p.id and v.status = 'ready' and p.id = p_course
    returning p.slug into v_slug;
    if not found then raise exception 'MATERIAL_NOT_FOUND'; end if;
  end if;
  perform public.write_audit(p_admin, 'courses', 'material_changed', v_slug,
    jsonb_build_object('free_pages', p_free, 'version', p_version));
  return jsonb_build_object('ok', true);
end $$;

-- Who a leaked copy belongs to.
create or replace function public.admin_copy_lookup(p_admin uuid, p_copy text) returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare v jsonb;
begin
  select jsonb_build_object('copy_id', c.copy_id, 'name', u.display_name, 'email', u.email, 'course', p.title,
                            'opened', c.created_at, 'accepted', c.accepted_at) into v
    from public.material_copies c join public.profiles u on u.id = c.user_id join public.products p on p.id = c.product_id
   where c.copy_id = upper(btrim(p_copy));
  if v is null then raise exception 'COPY_NOT_FOUND'; end if;
  perform public.write_audit(p_admin, 'access', 'copy_looked_up', v->>'copy_id');
  return v;
end $$;

revoke execute on function
  public.material_access(uuid, uuid), public.material_open(uuid, text), public.material_accept(uuid, uuid),
  public.material_page(uuid, uuid, integer), public.admin_material_start(uuid, uuid, text, text, integer),
  public.admin_material_put(uuid, jsonb), public.admin_material_finish(uuid, uuid), public.admin_material_info(uuid),
  public.admin_material_set(uuid, uuid, integer, uuid), public.admin_copy_lookup(uuid, text)
  from public, anon, authenticated;
