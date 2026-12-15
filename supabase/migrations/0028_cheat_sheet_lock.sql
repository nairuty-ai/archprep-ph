-- 0028_cheat_sheet_lock.sql
-- The cheat sheet is half free: Exam rules and Subject A cards. Subject B and
-- C cards and the night-before recap open with the cheat sheet (PHP 13) or any
-- reviewer or mock board. Locked text never reaches anyone else: the row is no
-- longer client-readable, and these two functions are the only way in.
-- Independent of 0027.

drop policy content_pages_select_enabled on public.content_pages;
create policy content_pages_select_enabled on public.content_pages
  for select to anon, authenticated
  using (slug <> 'ale-cheatsheet'
         and exists (select 1 from public.settings
                      where key = 'content_pages_enabled' and lower(btrim(value)) = 'on'));

-- What everyone may see. Mirrors js/app/content/lock.mjs.
create or replace function public.cheat_sheet_public() returns jsonb
language sql stable security definer
set search_path = public, pg_temp
as $$
  select jsonb_build_object('updated_at', p.updated_at, 'json',
    p.json || jsonb_build_object(
      'recap', '[]'::jsonb,
      'cards', (select jsonb_agg(
          case when c->>'tag' in ('X','A') then c
               else jsonb_build_object('tag', c->'tag', 'title', c->'title', 'locked', true,
                 'facts', case when c->>'type' = 'compare'
                   then jsonb_array_length(c#>'{left,items}') + jsonb_array_length(c#>'{right,items}')
                   else jsonb_array_length(c->'rows') end) end
          order by o)
        from jsonb_array_elements(p.json->'cards') with ordinality x(c, o))))
    from public.content_pages p
   where p.slug = 'ale-cheatsheet'
     and exists (select 1 from public.settings
                  where key = 'content_pages_enabled' and lower(btrim(value)) = 'on');
$$;

-- The whole sheet, for owners and admins. Using up mock attempts ('ended')
-- keeps it; a refund or revocation does not.
create or replace function public.cheat_sheet_full() returns jsonb
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null or not (
    public.is_admin(auth.uid()) or exists (
      select 1 from public.enrollments e join public.products p on p.id = e.product_id
       where e.user_id = auth.uid() and e.status in ('active','ended')
         and (e.expires_at is null or e.expires_at > now())
         and p.type in ('material','mock'))) then
    raise exception 'NO_ACCESS';
  end if;
  return (select json from public.content_pages where slug = 'ale-cheatsheet');
end $$;
revoke execute on function public.cheat_sheet_public(), public.cheat_sheet_full() from public, anon, authenticated;
grant execute on function public.cheat_sheet_public() to anon, authenticated;
grant execute on function public.cheat_sheet_full() to authenticated;

-- Draft until checkout works; publishing it turns the buy button on.
insert into public.products (slug, type, subject, title, subtitle, price_php, status, access_mode)
values ('ale-cheat-sheet', 'material', 'ALL', 'ALE Cheat Sheet (full)',
        'Every card for Subjects A, B and C plus the night-before recap. View online only.',
        13, 'draft', 'exam_date')
on conflict (slug) do nothing;

-- No commission is set for the cheat sheet (9 of 13 pesos would be wrong).
create or replace function public.referral_reward_for(p_product_id uuid, p_total_php integer)
returns integer
language sql stable
set search_path = public, pg_temp
as $$
  select case
    when coalesce(p_total_php, 0) <= 0 then 0
    when p.type = 'free' or p.slug = 'ale-cheat-sheet' then 0
    when p.type = 'quiz' then greatest(public.setting_int('referral_amount_quiz', 5), 0)
    else greatest(public.setting_int('referral_amount', 9), 0)
  end
  from public.products p where p.id = p_product_id;
$$;
