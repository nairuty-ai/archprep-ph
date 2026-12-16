-- 0034_material_30mb.sql
-- Reviewers may be up to 30 MB of page HTML (was 15 MB in 0032), so decks with
-- full-quality photos upload without being compressed first.
-- admin_material_put is 0032's, with only the limit changed. CREATE OR REPLACE
-- keeps its existing grants.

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
  if (select sum(octet_length(html)) from public.material_pages where version_id = p_version) > 30 * 1024 * 1024 then
    raise exception 'MATERIAL_TOO_BIG';
  end if;
  return jsonb_build_object('ok', true);
end $$;
