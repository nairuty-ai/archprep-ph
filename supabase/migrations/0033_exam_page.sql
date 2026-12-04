-- 0033_exam_page.sql
-- What the exam page reads. Starting, autosaving, grading and auto-submit are
-- in 0021; these add the reads around them. Correct answers leave the
-- database only after an attempt is submitted (exam_review), and only as far
-- as the answer_reveal_mode setting allows.

-- Before starting: the quiz, how many attempts are left, an open attempt, past results.
create or replace function public.exam_info(p_uid uuid, p_quiz uuid) returns jsonb
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
declare
  v_q    public.quizzes;
  v_p    public.products;
  v_e    public.enrollments;
  v_free boolean;
begin
  select * into v_q from public.quizzes where id = p_quiz and status = 'published';
  if not found then raise exception 'QUIZ_NOT_FOUND'; end if;
  select p.* into v_p from public.pack_quizzes k join public.products p on p.id = k.product_id
   where k.quiz_id = p_quiz order by (p.type = 'free') desc, p.created_at limit 1;
  v_free := exists (select 1 from public.pack_quizzes k join public.products p on p.id = k.product_id
                     where k.quiz_id = p_quiz and p.type = 'free' and p.status = 'published');
  select e.* into v_e from public.enrollments e join public.pack_quizzes k on k.product_id = e.product_id
   where k.quiz_id = p_quiz and e.user_id = p_uid and e.status = 'active'
     and (e.expires_at is null or e.expires_at > now())
     and (e.attempts_allowed is null or e.attempts_used < e.attempts_allowed)
   order by e.created_at limit 1;
  return jsonb_build_object(
    'quiz_id', v_q.id, 'title', v_q.title, 'subject', v_q.subject, 'time_limit_sec', v_q.time_limit_sec,
    'questions', (select count(*) from public.questions where quiz_id = p_quiz and status = 'published'),
    'product_slug', v_p.slug, 'product_title', v_p.title, 'free', v_free,
    'can_start', v_free or v_e.id is not null,
    'attempts_left', case when v_free then null when v_e.attempts_allowed is null then null
                          else v_e.attempts_allowed - v_e.attempts_used end,
    'open_attempt', (select id from public.attempts where user_id = p_uid and quiz_id = p_quiz and status = 'in_progress'),
    'other_open', exists (select 1 from public.attempts where user_id = p_uid and quiz_id <> p_quiz and status = 'in_progress'
                            and (ends_at is null or ends_at > now())),
    'past', coalesce((select jsonb_agg(jsonb_build_object('attempt_id', a.id, 'attempt_no', a.attempt_no,
               'pct', case when a.total > 0 then round(a.score * 100.0 / a.total)::integer else 0 end,
               'submitted_at', a.submitted_at) order by a.submitted_at desc)
             from public.attempts a where a.user_id = p_uid and a.quiz_id = p_quiz and a.status = 'submitted'), '[]'::jsonb));
end $$;

-- An open attempt: its questions (no answers) and what was saved so far.
create or replace function public.exam_load(p_uid uuid, p_attempt uuid) returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare v_a public.attempts;
begin
  select * into v_a from public.attempts where id = p_attempt and user_id = p_uid;
  if not found then raise exception 'ATTEMPT_NOT_FOUND'; end if;
  if v_a.status = 'in_progress' and v_a.ends_at is not null and v_a.ends_at <= now() then
    perform public.submit_attempt(v_a.id, null, true);
    select * into v_a from public.attempts where id = p_attempt;
  end if;
  return jsonb_build_object(
    'attempt_id', v_a.id, 'quiz_id', v_a.quiz_id, 'attempt_no', v_a.attempt_no, 'status', v_a.status,
    'title', (select title from public.quizzes where id = v_a.quiz_id),
    'started_at', v_a.started_at, 'ends_at', v_a.ends_at, 'server_now', now(),
    'questions', case when v_a.status = 'in_progress' then (
      select jsonb_agg(jsonb_build_object('id', q.id, 'text', q.question_text, 'options', q.options,
                                          'subject', q.subject, 'topic', q.topic) order by u.o)
        from unnest(v_a.question_ids) with ordinality u(id, o) join public.questions q on q.id = u.id) end,
    'answers', coalesce((select jsonb_agg(jsonb_build_object('question_id', question_id, 'choice', choice, 'flagged', flagged))
                           from public.attempt_answers where attempt_id = v_a.id), '[]'::jsonb));
end $$;

-- After submitting: the result and every item with the student's choice.
create or replace function public.exam_review(p_uid uuid, p_attempt uuid) returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_a    public.attempts;
  v_mode text := coalesce((select value from public.settings where key = 'answer_reveal_mode'), 'answered_only');
begin
  select * into v_a from public.attempts where id = p_attempt and user_id = p_uid;
  if not found then raise exception 'ATTEMPT_NOT_FOUND'; end if;
  if v_a.status <> 'submitted' then raise exception 'ATTEMPT_OPEN'; end if;
  return public.attempt_result(v_a) || jsonb_build_object(
    'title', (select title from public.quizzes where id = v_a.quiz_id),
    'reveal', v_mode,
    'items', (select jsonb_agg(jsonb_build_object(
        'id', q.id, 'text', q.question_text, 'options', q.options, 'topic', q.topic, 'subject', q.subject,
        'choice', aa.choice, 'flagged', coalesce(aa.flagged, false),
        'correct', aa.choice is not null and aa.choice = q.correct_index,
        'correct_index', case when v_mode = 'all' or (v_mode = 'answered_only' and aa.choice is not null) then q.correct_index end,
        'explanation', case when v_mode = 'all' or (v_mode = 'answered_only' and aa.choice is not null) then q.explanation end)
        order by u.o)
      from unnest(v_a.question_ids) with ordinality u(id, o)
      join public.questions q on q.id = u.id
      left join public.attempt_answers aa on aa.attempt_id = v_a.id and aa.question_id = q.id));
end $$;

revoke execute on function public.exam_info(uuid, uuid), public.exam_load(uuid, uuid), public.exam_review(uuid, uuid)
  from public, anon, authenticated;
