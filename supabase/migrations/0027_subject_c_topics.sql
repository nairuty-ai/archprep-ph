-- 0027_subject_c_topics.sql
-- Subject C (Architectural Design & Site Planning, exam Day 2) and the fixed
-- list of question topics from the PRC syllabi.
--
-- Products, quizzes and questions accept subject C. questions.topic_code points
-- at topics; the older free-text questions.topic is left as it is. The
-- composite key keeps a question's subject and its topic's subject the same.
-- submit_attempt is 0021's, except that a quiz's own subject may now be C.

alter table public.products  drop constraint products_subject_check,
  add constraint products_subject_check  check (subject in ('A','B','C','ALL'));
alter table public.quizzes   drop constraint quizzes_subject_check,
  add constraint quizzes_subject_check   check (subject in ('A','B','C','ALL'));
alter table public.questions drop constraint questions_subject_check,
  add constraint questions_subject_check check (subject in ('A','B','C'));

create table public.topics (
  code       text primary key check (code ~ '^[ABC]-[A-Z]{3}-[0-9]{2}$'),
  subject    text not null check (subject in ('A','B','C')),
  part       text not null,
  title      text not null,
  sort_order integer not null unique,
  unique (subject, code),
  constraint topics_code_subject_check check (left(code, 1) = subject)
);

insert into public.topics (code, subject, part, title, sort_order) values
  ('A-HIS-01', 'A', 'History of Architecture', 'Introduction & prehistoric architecture', 1),
  ('A-HIS-02', 'A', 'History of Architecture', 'Egyptian & West Asiatic', 2),
  ('A-HIS-03', 'A', 'History of Architecture', 'Greek & Roman', 3),
  ('A-HIS-04', 'A', 'History of Architecture', 'Early Christian, Byzantine & Romanesque', 4),
  ('A-HIS-05', 'A', 'History of Architecture', 'Gothic', 5),
  ('A-HIS-06', 'A', 'History of Architecture', 'Renaissance', 6),
  ('A-HIS-07', 'A', 'History of Architecture', '19th–20th century: Britain, Europe, Americas, Africa, Australia, NZ', 7),
  ('A-HIS-08', 'A', 'History of Architecture', 'Asia & the Pacific', 8),
  ('A-HIS-09', 'A', 'History of Architecture', 'Philippine architecture & conservation', 9),
  ('A-THE-01', 'A', 'Theory of Architecture', 'Elements & principles of design', 10),
  ('A-THE-02', 'A', 'Theory of Architecture', 'Design perception: anthropometrics, proxemics, psychology of space', 11),
  ('A-THE-03', 'A', 'Theory of Architecture', 'Tropical architecture', 12),
  ('A-THE-04', 'A', 'Theory of Architecture', 'Masters of architecture', 13),
  ('A-PRA-01', 'A', 'Architectural Practice', 'RA 9266, professional organization & Code of Ethics', 14),
  ('A-PRA-02', 'A', 'Architectural Practice', 'Standards of Professional Practice: services, fees, competitions', 15),
  ('A-PRA-03', 'A', 'Architectural Practice', 'PD 1096: general provisions & occupancy', 16),
  ('A-PRA-04', 'A', 'Architectural Practice', 'PD 1096: development controls', 17),
  ('A-PRA-05', 'A', 'Architectural Practice', 'BP 344 & RA 9514', 18),
  ('A-PRA-06', 'A', 'Architectural Practice', 'Real estate, subdivision & housing laws', 19),
  ('A-PRA-07', 'A', 'Architectural Practice', 'Contract documents, specifications, quantities & business law', 20),
  ('A-PLA-01', 'A', 'Theory & Principles of Planning', 'General principles & history of planning', 21),
  ('A-PLA-02', 'A', 'Theory & Principles of Planning', 'Urban & regional planning, land use & urban design', 22),
  ('A-PLA-03', 'A', 'Theory & Principles of Planning', 'Housing & human settlements', 23),
  ('A-PLA-04', 'A', 'Theory & Principles of Planning', 'Site planning & landscape architecture', 24),
  ('B-STR-01', 'B', 'Structural Design', 'Mechanics, strength of materials & theory of structures', 25),
  ('B-STR-02', 'B', 'Structural Design', 'Timber', 26),
  ('B-STR-03', 'B', 'Structural Design', 'Reinforced concrete', 27),
  ('B-STR-04', 'B', 'Structural Design', 'Structural steel', 28),
  ('B-STR-05', 'B', 'Structural Design', 'Seismic, composite & advanced systems', 29),
  ('B-MAT-01', 'B', 'Building Materials & Methods of Construction', 'Civil works, concrete & masonry', 30),
  ('B-MAT-02', 'B', 'Building Materials & Methods of Construction', 'Carpentry & joinery', 31),
  ('B-MAT-03', 'B', 'Building Materials & Methods of Construction', 'Structural steel, sheet metal & tinsmithry', 32),
  ('B-MAT-04', 'B', 'Building Materials & Methods of Construction', 'Waterproofing, insulation, glass & painting', 33),
  ('B-MAT-05', 'B', 'Building Materials & Methods of Construction', 'Fenestration, hardware & specialized works', 34),
  ('B-UTI-01', 'B', 'Utilities', 'Water supply, plumbing & fixtures', 35),
  ('B-UTI-02', 'B', 'Utilities', 'Drainage, sewerage & waste treatment', 36),
  ('B-UTI-03', 'B', 'Utilities', 'HVAC, conveyors & mechanical equipment', 37),
  ('B-UTI-04', 'B', 'Utilities', 'Electrical, lighting & alternative power', 38),
  ('B-UTI-05', 'B', 'Utilities', 'Acoustics & illumination', 39),
  ('B-UTI-06', 'B', 'Utilities', 'Fire protection, disaster mitigation & security', 40),
  ('B-UTI-07', 'B', 'Utilities', 'Communications & intelligent buildings', 41),
  ('C-BLD-01', 'C', 'Building Types', 'Residential & subdivisions', 42),
  ('C-BLD-02', 'C', 'Building Types', 'Commercial & business', 43),
  ('C-BLD-03', 'C', 'Building Types', 'Industrial & agricultural', 44),
  ('C-BLD-04', 'C', 'Building Types', 'Educational & cultural', 45),
  ('C-BLD-05', 'C', 'Building Types', 'Health & medical', 46),
  ('C-BLD-06', 'C', 'Building Types', 'Governmental & quasi-public', 47),
  ('C-BLD-07', 'C', 'Building Types', 'Parks, recreation & sports', 48),
  ('C-BLD-08', 'C', 'Building Types', 'Religious & funerary', 49),
  ('C-BLD-09', 'C', 'Building Types', 'Transportation, service & military facilities', 50),
  ('C-BLD-10', 'C', 'Building Types', 'Complex projects', 51),
  ('C-SKL-01', 'C', 'Design & Site Skills', 'Space programming & area computation', 52),
  ('C-SKL-02', 'C', 'Design & Site Skills', 'Site analysis & development controls', 53),
  ('C-SKL-03', 'C', 'Design & Site Skills', 'Circulation, adjacency & systems integration', 54);

alter table public.questions
  add column topic_code text,
  add constraint questions_topic_needs_subject_check
    check (topic_code is null or subject is not null),
  add constraint questions_topic_code_fkey
    foreign key (subject, topic_code) references public.topics (subject, code);
create index questions_topic_code_idx on public.questions (topic_code);

-- Catalog metadata: anyone may read it, only the service role may write it.
alter table public.topics enable row level security;
revoke all on public.topics from anon, authenticated;
grant select on public.topics to anon, authenticated;
create policy topics_select_all on public.topics
  for select to anon, authenticated using (true);

-- p_uid null = the system (auto-submit job).
create or replace function public.submit_attempt(
  p_attempt_id uuid, p_uid uuid, p_auto boolean default false
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_a         public.attempts;
  v_e         public.enrollments;
  v_score     integer;
  v_total     integer;
  v_breakdown jsonb;
  v_result    jsonb;
begin
  select * into v_a from public.attempts where id = p_attempt_id for update;
  if not found or (p_uid is not null and v_a.user_id <> p_uid) then
    raise exception 'ATTEMPT_NOT_FOUND';
  end if;
  if v_a.status = 'submitted' then
    return public.attempt_result(v_a);
  end if;

  -- Unanswered items count as wrong. Subject per question, falling back to
  -- the quiz subject.
  with q as (
    select u.qid, qs.correct_index,
           coalesce(qs.subject, case when z.subject in ('A','B','C') then z.subject end, 'ALL') as subj
      from unnest(v_a.question_ids) as u(qid)
      join public.questions qs on qs.id = u.qid
      join public.quizzes z on z.id = qs.quiz_id),
  g as (
    select q.subj, (aa.choice is not null and aa.choice = q.correct_index) as ok
      from q left join public.attempt_answers aa
        on aa.attempt_id = v_a.id and aa.question_id = q.qid),
  s as (
    select subj, count(*) filter (where ok) as c, count(*) as t from g group by subj)
  select coalesce(sum(c), 0)::integer, coalesce(sum(t), 0)::integer,
         coalesce(jsonb_object_agg(subj, jsonb_build_object('correct', c, 'total', t)), '{}'::jsonb)
    into v_score, v_total, v_breakdown
    from s;

  update public.attempts
     set status = 'submitted', submitted_at = now(), auto_submitted = coalesce(p_auto, false),
         score = v_score, total = v_total, breakdown = v_breakdown
   where id = v_a.id
  returning * into v_a;

  v_result := public.attempt_result(v_a);

  if v_a.enrollment_id is not null then
    select * into v_e from public.enrollments where id = v_a.enrollment_id;
    if v_e.attempts_allowed is not null and v_e.attempts_allowed - v_e.attempts_used = 1 then
      perform public.enqueue_email('E10',
        (select email from public.profiles where id = v_a.user_id),
        jsonb_build_object('name', (select display_name from public.profiles where id = v_a.user_id),
                           'quiz', (select title from public.quizzes where id = v_a.quiz_id),
                           'pct', v_result->'pct', 'breakdown', v_breakdown,
                           'attempts_left', 1, 'attempts_allowed', v_e.attempts_allowed),
        'E10:' || v_e.id);
    end if;
  end if;

  return v_result;
end $$;
