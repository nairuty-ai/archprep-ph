-- 0029_admin_courses.sql
-- Admin portal "Courses": one form per course. Quiz-like courses (quiz, mock,
-- free) get one quiz, created and linked here, so an admin never handles
-- quizzes and packs separately. Every write is one transaction and audited
-- (BACKEND_RULES §0.7, §1, §8, §11). Service role only, except am_i_admin().

-- Courses and questions are their own audit areas (0013 listed seven).
alter table public.audit_log drop constraint audit_log_area_check,
  add constraint audit_log_area_check check (area in
    ('payments','access','content','courses','questions','referrals','settings','auth','system'));

-- Lets the site show an "Admin" link. Admin functions check again on the server.
create or replace function public.am_i_admin() returns boolean
language sql stable security definer
set search_path = public, pg_temp
as $$ select auth.uid() is not null and public.is_admin(auth.uid()) $$;

create or replace function public.admin_course_quiz(p_product uuid) returns uuid
language sql stable
set search_path = public, pg_temp
as $$
  select quiz_id from public.pack_quizzes where product_id = p_product
   order by sort_order, quiz_id limit 1
$$;

create or replace function public.admin_courses_list() returns jsonb
language sql stable security definer
set search_path = public, pg_temp
as $$
  select jsonb_build_object(
    'subjects', (select to_jsonb(array(
        select s from unnest(array['A','B','C']) s
         where pg_get_constraintdef(c.oid) like '%''' || s || '''%' order by s))
      from pg_constraint c
     where c.conrelid = 'public.questions'::regclass and c.conname = 'questions_subject_check'),
    'students', (select count(*) from public.profiles where signup_completed_at is not null),
    'courses', coalesce((select jsonb_agg(x order by x.sort_order nulls last, x.created_at) from (
      select p.id, p.slug, p.type, p.subject, p.title, p.subtitle, p.description, p.price_php,
             p.includes, p.thumbnail_path, p.material_path is not null as has_file, p.material_pages,
             p.status, p.sort_order, p.attempts_per_purchase, p.created_at, p.updated_at,
             z.time_limit_sec,
             (select count(*) from public.questions q where q.quiz_id = z.id and q.status = 'published') as live_questions,
             (select count(*) from public.questions q where q.quiz_id = z.id and q.status = 'draft') as draft_questions,
             (select count(*) from public.enrollments e where e.product_id = p.id and e.status = 'active') as students
        from public.products p
        left join public.quizzes z on z.id = public.admin_course_quiz(p.id)) x), '[]'::jsonb));
$$;

-- p_data: type (create only), subject, title, subtitle, description, price_php,
-- includes (array of text), time_limit_min.
create or replace function public.admin_course_save(p_admin uuid, p_id uuid, p_data jsonb) returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_p       public.products;
  v_old     public.products;
  v_type    text;
  v_subject text := upper(btrim(coalesce(p_data->>'subject', '')));
  v_title   text := btrim(coalesce(p_data->>'title', ''));
  v_price   integer;
  v_min     integer;
  v_inc     jsonb := coalesce(p_data->'includes', '[]'::jsonb);
  v_slug    text;
  v_base    text;
  v_n       integer := 1;
  v_quiz    uuid;
begin
  if p_id is not null then
    select * into v_old from public.products where id = p_id for update;
    if not found then raise exception 'COURSE_NOT_FOUND'; end if;
    v_type := v_old.type;
  else
    v_type := p_data->>'type';
  end if;
  if v_type is null or v_type not in ('material','quiz','mock','free') then raise exception 'TYPE_INVALID'; end if;
  if char_length(v_title) not between 3 and 120 then raise exception 'TITLE_INVALID'; end if;
  if char_length(coalesce(p_data->>'subtitle', '')) > 200
     or char_length(coalesce(p_data->>'description', '')) > 5000
     or jsonb_typeof(v_inc) <> 'array' or jsonb_array_length(v_inc) > 12
     or exists (select 1 from jsonb_array_elements(v_inc) e
                 where jsonb_typeof(e) <> 'string' or char_length(e #>> '{}') > 160) then
    raise exception 'TEXT_TOO_LONG';
  end if;
  -- §1: reviewers and quiz packs cover one subject; the mock covers all.
  if v_type = 'mock' then v_subject := 'ALL'; end if;
  if v_subject not in ('A','B','C','ALL')
     or (v_subject = 'ALL' and v_type in ('material','quiz')
         and coalesce(v_old.slug, '') <> 'ale-cheat-sheet') then
    raise exception 'SUBJECT_INVALID';
  end if;
  if v_type = 'free' then
    v_price := 0;
  else
    if coalesce(p_data->>'price_php', '') !~ '^[0-9]{1,5}$' or (p_data->>'price_php')::integer < 1 then
      raise exception 'PRICE_INVALID';
    end if;
    v_price := (p_data->>'price_php')::integer;
  end if;
  if coalesce(p_data->>'time_limit_min', '0') !~ '^[0-9]{1,3}$' then raise exception 'TIME_INVALID'; end if;
  v_min := coalesce(p_data->>'time_limit_min', '0')::integer;
  if v_type in ('quiz','mock') and v_min < 1 then raise exception 'TIME_INVALID'; end if;

  if p_id is null then
    v_base := coalesce(nullif(left(btrim(regexp_replace(lower(v_title), '[^a-z0-9]+', '-', 'g'), '-'), 60), ''), 'course');
    v_slug := v_base;
    while exists (select 1 from public.products where slug = v_slug)
       or exists (select 1 from public.quizzes where slug = v_slug) loop
      v_n := v_n + 1;
      v_slug := v_base || '-' || v_n;
    end loop;
    insert into public.products
      (slug, type, subject, title, subtitle, description, price_php, includes, status,
       access_mode, attempts_per_purchase, sort_order)
    values (v_slug, v_type, v_subject, v_title,
       nullif(btrim(coalesce(p_data->>'subtitle', '')), ''),
       nullif(btrim(coalesce(p_data->>'description', '')), ''), v_price, v_inc, 'draft',
       case v_type when 'material' then 'exam_date' when 'free' then 'unlimited' else 'attempts' end,
       case when v_type in ('quiz','mock') then public.setting_int('quiz_attempts', 2) end,
       (select coalesce(max(sort_order), 0) + 1 from public.products))
    returning * into v_p;
    if v_type <> 'material' then
      insert into public.quizzes (slug, title, subject, time_limit_sec, status)
      values (v_slug, v_title, v_subject, v_min * 60, 'draft') returning id into v_quiz;
      insert into public.pack_quizzes (product_id, quiz_id, sort_order) values (v_p.id, v_quiz, 1);
    end if;
  else
    update public.products set
      subject = v_subject, title = v_title,
      subtitle = nullif(btrim(coalesce(p_data->>'subtitle', '')), ''),
      description = nullif(btrim(coalesce(p_data->>'description', '')), ''),
      price_php = v_price, includes = v_inc
     where id = p_id returning * into v_p;
    update public.quizzes set title = v_title, subject = v_subject, time_limit_sec = v_min * 60
     where id = public.admin_course_quiz(p_id);
    if v_subject <> 'ALL' and v_subject <> v_old.subject then
      update public.questions set subject = v_subject
       where quiz_id = public.admin_course_quiz(p_id) and status <> 'archived';
    end if;
  end if;

  perform public.write_audit(p_admin, 'courses',
    case when p_id is null then 'course_created' else 'course_updated' end, v_p.slug,
    jsonb_strip_nulls(jsonb_build_object('title', v_p.title, 'price', v_p.price_php,
      'old_title', case when v_old.title <> v_p.title then v_old.title end,
      'old_price', case when v_old.price_php <> v_p.price_php then v_old.price_php end)));
  return jsonb_build_object('id', v_p.id, 'slug', v_p.slug);
end $$;

create or replace function public.admin_course_set_status(p_admin uuid, p_id uuid, p_status text) returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_p    public.products;
  v_quiz uuid := public.admin_course_quiz(p_id);
begin
  select * into v_p from public.products where id = p_id for update;
  if not found then raise exception 'COURSE_NOT_FOUND'; end if;
  if p_status is null or p_status not in ('published','unpublished') then raise exception 'STATUS_INVALID'; end if;
  if p_status = 'published' then
    if v_p.slug = 'ale-cheat-sheet' then raise exception 'CHECKOUT_NOT_READY'; end if;
    if v_p.type = 'material' and v_p.material_path is null then raise exception 'NEEDS_FILE'; end if;
    if v_p.type <> 'material' and not exists (
         select 1 from public.questions where quiz_id = v_quiz and status = 'published') then
      raise exception 'NEEDS_QUESTIONS';
    end if;
    update public.quizzes set status = 'published' where id = v_quiz;
  end if;
  -- Unpublishing hides the course; the quiz stays open for people who own it (§1).
  update public.products set status = p_status where id = p_id;
  perform public.write_audit(p_admin, 'courses',
    case p_status when 'published' then 'course_published' else 'course_unpublished' end, v_p.slug);
  return jsonb_build_object('ok', true);
end $$;

-- Only a course nobody has ordered, owned or attempted.
create or replace function public.admin_course_delete(p_admin uuid, p_id uuid) returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_p    public.products;
  v_quiz uuid := public.admin_course_quiz(p_id);
begin
  select * into v_p from public.products where id = p_id for update;
  if not found then raise exception 'COURSE_NOT_FOUND'; end if;
  if v_p.status = 'published' then raise exception 'COURSE_IS_LIVE'; end if;
  if v_p.slug = 'ale-cheat-sheet'
     or exists (select 1 from public.orders where product_id = p_id)
     or exists (select 1 from public.enrollments where product_id = p_id)
     or exists (select 1 from public.attempts where quiz_id = v_quiz)
     or exists (select 1 from public.coupons where p_id = any (product_ids)) then
    raise exception 'COURSE_IN_USE';
  end if;
  delete from public.products where id = p_id;
  if not exists (select 1 from public.pack_quizzes where quiz_id = v_quiz) then
    delete from public.quizzes where id = v_quiz;
  end if;
  perform public.write_audit(p_admin, 'courses', 'course_deleted', v_p.slug, jsonb_build_object('title', v_p.title));
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.admin_course_media(
  p_admin uuid, p_id uuid, p_kind text, p_path text, p_pages integer default 0
) returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare v_p public.products;
begin
  select * into v_p from public.products where id = p_id for update;
  if not found then raise exception 'COURSE_NOT_FOUND'; end if;
  if p_path is null or p_path not like p_id::text || '/%' then raise exception 'FILE_INVALID'; end if;
  if p_kind = 'cover' then
    update public.products set thumbnail_path = p_path where id = p_id;
  elsif p_kind = 'file' and v_p.type = 'material' then
    update public.products set material_path = p_path, material_pages = greatest(coalesce(p_pages, 0), 0) where id = p_id;
  else
    raise exception 'FILE_INVALID';
  end if;
  perform public.write_audit(p_admin, 'courses', 'course_' || p_kind || '_uploaded', v_p.slug,
    jsonb_build_object('path', p_path));
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.admin_courses_reorder(p_admin uuid, p_ids uuid[]) returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
  update public.products p set sort_order = o.n
    from unnest(p_ids) with ordinality o(id, n) where p.id = o.id;
  perform public.write_audit(p_admin, 'courses', 'courses_reordered', null);
  return jsonb_build_object('ok', true);
end $$;

-- ---------------------------------------------------------------------------
-- Questions
-- ---------------------------------------------------------------------------
-- Reason a question cannot be saved, or null.
create or replace function public.admin_question_problem(p_q jsonb, p_course_subject text) returns text
language sql immutable
set search_path = public, pg_temp
as $$
  select case
    when p_q is null or jsonb_typeof(p_q) <> 'object' then 'QUESTION_INVALID'
    when char_length(btrim(coalesce(p_q->>'text', ''))) not between 3 and 2000 then 'QUESTION_TEXT'
    when jsonb_typeof(p_q->'options') is distinct from 'array' then 'QUESTION_OPTIONS'
    when jsonb_array_length(p_q->'options') not between 2 and 6
      or exists (select 1 from jsonb_array_elements(p_q->'options') e
                  where jsonb_typeof(e) <> 'string' or char_length(btrim(e #>> '{}')) not between 1 and 500)
      then 'QUESTION_OPTIONS'
    when (select count(distinct lower(btrim(e))) from jsonb_array_elements_text(p_q->'options') e)
         <> jsonb_array_length(p_q->'options') then 'QUESTION_SAME_OPTIONS'
    when coalesce(p_q->>'correct_index', '') !~ '^[0-5]$' then 'QUESTION_ANSWER'
    when (p_q->>'correct_index')::integer >= jsonb_array_length(p_q->'options') then 'QUESTION_ANSWER'
    when char_length(coalesce(p_q->>'explanation', '')) > 4000
      or char_length(coalesce(p_q->>'topic', '')) > 120 then 'TEXT_TOO_LONG'
    when p_course_subject = 'ALL' and coalesce(p_q->>'subject', '') not in ('A','B','C') then 'QUESTION_SUBJECT'
  end
$$;

create or replace function public.admin_question_insert(
  p_quiz uuid, p_course_subject text, p_q jsonb, p_number integer, p_status text,
  p_lineage uuid default gen_random_uuid(), p_version integer default 1
) returns uuid
language sql
set search_path = public, pg_temp
as $$
  insert into public.questions
    (quiz_id, question_number, question_text, options, correct_index, explanation, topic, subject, status, lineage_id, version)
  values (p_quiz, p_number, btrim(p_q->>'text'),
    (select jsonb_agg(btrim(e) order by o) from jsonb_array_elements_text(p_q->'options') with ordinality x(e, o)),
    (p_q->>'correct_index')::integer, nullif(btrim(coalesce(p_q->>'explanation', '')), ''),
    nullif(btrim(coalesce(p_q->>'topic', '')), ''),
    case when p_course_subject = 'ALL' then p_q->>'subject' else p_course_subject end,
    p_status, p_lineage, p_version)
  returning id
$$;

create or replace function public.admin_questions_list(p_course uuid) returns jsonb
language sql stable security definer
set search_path = public, pg_temp
as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'number', question_number, 'text', question_text,
      'options', options, 'correct_index', correct_index, 'explanation', explanation, 'topic', topic,
      'subject', subject, 'status', status) order by question_number), '[]'::jsonb)
    from public.questions where quiz_id = public.admin_course_quiz(p_course) and status <> 'archived'
$$;

-- New question (p_id null), or an edit: the old version is archived and past
-- attempts keep pointing at it (§8). p_status null keeps an edit's status.
create or replace function public.admin_question_save(
  p_admin uuid, p_course uuid, p_id uuid, p_q jsonb, p_status text default null
) returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_quiz    uuid := public.admin_course_quiz(p_course);
  v_subject text;
  v_old     public.questions;
  v_problem text;
  v_id      uuid;
begin
  -- The quiz row lock serializes numbering.
  select subject into v_subject from public.quizzes where id = v_quiz for update;
  if not found then raise exception 'COURSE_NOT_FOUND'; end if;
  v_problem := public.admin_question_problem(p_q, v_subject);
  if v_problem is not null then raise exception '%', v_problem; end if;
  if p_status is not null and p_status not in ('draft','published') then raise exception 'STATUS_INVALID'; end if;
  if p_id is null then
    v_id := public.admin_question_insert(v_quiz, v_subject, p_q,
      (select coalesce(max(question_number), 0) + 1 from public.questions where quiz_id = v_quiz and status <> 'archived'),
      coalesce(p_status, 'published'));
  else
    select * into v_old from public.questions
     where id = p_id and quiz_id = v_quiz and status <> 'archived' for update;
    if not found then raise exception 'QUESTION_NOT_FOUND'; end if;
    update public.questions set status = 'archived' where id = p_id;
    v_id := public.admin_question_insert(v_quiz, v_subject, p_q, v_old.question_number,
      coalesce(p_status, v_old.status), v_old.lineage_id, v_old.version + 1);
  end if;
  perform public.write_audit(p_admin, 'questions',
    case when p_id is null then 'question_added' else 'question_edited' end, v_id::text,
    jsonb_build_object('course', p_course));
  return jsonb_build_object('id', v_id);
end $$;

-- Archive, never delete. A live quiz keeps at least one live question.
create or replace function public.admin_question_remove(p_admin uuid, p_course uuid, p_id uuid) returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare v_quiz uuid := public.admin_course_quiz(p_course);
begin
  perform 1 from public.quizzes where id = v_quiz for update;
  update public.questions set status = 'archived' where id = p_id and quiz_id = v_quiz and status <> 'archived';
  if not found then raise exception 'QUESTION_NOT_FOUND'; end if;
  if exists (select 1 from public.products where id = p_course and status = 'published')
     and not exists (select 1 from public.questions where quiz_id = v_quiz and status = 'published') then
    raise exception 'LAST_QUESTION';
  end if;
  perform public.write_audit(p_admin, 'questions', 'question_removed', p_id::text, jsonb_build_object('course', p_course));
  return jsonb_build_object('ok', true);
end $$;

-- §11 import: all valid rows as drafts in one transaction, invalid ones listed.
create or replace function public.admin_questions_import(p_admin uuid, p_course uuid, p_rows jsonb) returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_quiz    uuid := public.admin_course_quiz(p_course);
  v_subject text;
  v_n       integer;
  v_row     record;
  v_problem text;
  v_bad     jsonb := '[]'::jsonb;
  v_ok      integer := 0;
begin
  select subject into v_subject from public.quizzes where id = v_quiz for update;
  if not found then raise exception 'COURSE_NOT_FOUND'; end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) = 0 then raise exception 'IMPORT_EMPTY'; end if;
  if jsonb_array_length(p_rows) > 500 then raise exception 'IMPORT_TOO_MANY'; end if;
  select coalesce(max(question_number), 0) into v_n from public.questions where quiz_id = v_quiz and status <> 'archived';
  for v_row in select value as q, ordinality as i from jsonb_array_elements(p_rows) with ordinality loop
    v_problem := public.admin_question_problem(v_row.q, v_subject);
    if v_problem is null then
      v_n := v_n + 1;
      v_ok := v_ok + 1;
      perform public.admin_question_insert(v_quiz, v_subject, v_row.q, v_n, 'draft');
    else
      v_bad := v_bad || jsonb_build_object('row', v_row.i, 'reason', v_problem);
    end if;
  end loop;
  if v_ok > 0 then
    perform public.write_audit(p_admin, 'questions', 'questions_imported', p_course::text,
      jsonb_build_object('added', v_ok, 'rejected', jsonb_array_length(v_bad)));
  end if;
  return jsonb_build_object('added', v_ok, 'rejected', v_bad);
end $$;

create or replace function public.admin_questions_publish(p_admin uuid, p_course uuid) returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare v_n integer;
begin
  update public.questions set status = 'published'
   where quiz_id = public.admin_course_quiz(p_course) and status = 'draft' and correct_index is not null;
  get diagnostics v_n = row_count;
  perform public.write_audit(p_admin, 'questions', 'questions_published', p_course::text, jsonb_build_object('count', v_n));
  return jsonb_build_object('published', v_n);
end $$;

-- ---------------------------------------------------------------------------
-- Website text an admin may change here. The exam date goes through
-- set_exam_date() (0020), which also moves student access.
-- ---------------------------------------------------------------------------
create or replace function public.admin_site_setting(p_admin uuid, p_key text, p_value text) returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_old text;
  v_val text := btrim(coalesce(p_value, ''));
begin
  if p_key is null or p_key not in ('announcement_banner','contact_email') then raise exception 'SETTING_INVALID'; end if;
  if p_key = 'contact_email' and v_val !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then raise exception 'EMAIL_INVALID'; end if;
  if char_length(v_val) > 200 then raise exception 'TEXT_TOO_LONG'; end if;
  select value into v_old from public.settings where key = p_key for update;
  if v_old is distinct from v_val then
    update public.settings set value = v_val, updated_at = now() where key = p_key;
    perform public.write_audit(p_admin, 'settings', 'setting_changed', p_key, jsonb_build_object('from', v_old, 'to', v_val));
  end if;
  return jsonb_build_object('ok', true);
end $$;

revoke execute on function
  public.am_i_admin(), public.admin_course_quiz(uuid), public.admin_courses_list(),
  public.admin_course_save(uuid, uuid, jsonb), public.admin_course_set_status(uuid, uuid, text),
  public.admin_course_delete(uuid, uuid), public.admin_course_media(uuid, uuid, text, text, integer),
  public.admin_courses_reorder(uuid, uuid[]), public.admin_question_problem(jsonb, text),
  public.admin_question_insert(uuid, text, jsonb, integer, text, uuid, integer),
  public.admin_questions_list(uuid), public.admin_question_save(uuid, uuid, uuid, jsonb, text),
  public.admin_question_remove(uuid, uuid, uuid), public.admin_questions_import(uuid, uuid, jsonb),
  public.admin_questions_publish(uuid, uuid), public.admin_site_setting(uuid, text, text)
  from public, anon, authenticated;
grant execute on function public.am_i_admin() to authenticated;

-- Upload limits, where a current Supabase Storage schema exists.
do $$
begin
  update storage.buckets set file_size_limit = 52428800, allowed_mime_types = array['application/pdf'] where id = 'materials';
  update storage.buckets set file_size_limit = 5242880,
         allowed_mime_types = array['image/jpeg','image/png','image/webp'] where id = 'thumbnails';
exception when others then
  raise notice 'storage limits skipped: %', sqlerrm;
end $$;
