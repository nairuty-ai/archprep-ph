-- acceptance.sql: BACKEND_RULES.md §14 acceptance tests at the database level.
--
-- Run against a THROWAWAY database with every migration applied:
--   psql -v ON_ERROR_STOP=1 -f supabase/tests/acceptance.sql
-- Every check prints PASS/FAIL; the script raises at the end if any failed.
-- Test 2 (missed webhook -> reconciliation) needs PayMongo and is covered by
-- the Edge Function tests; its database half (fulfil from the job) is #2b.
-- The truly concurrent versions of tests 3 and 5 are in concurrency.sh.

create temp table t_results (n serial, name text, ok boolean, detail text);

create function pg_temp.check(p_name text, p_ok boolean, p_detail text default null) returns void
language sql as $$ insert into t_results (name, ok, detail) values (p_name, coalesce(p_ok, false), p_detail) $$;

-- Runs a statement and returns 'OK' or the exception message.
create function pg_temp.try(p_sql text) returns text
language plpgsql as $$
begin
  execute p_sql;
  return 'OK';
exception when others then
  return sqlerrm;
end $$;

-- ---------------------------------------------------------------------------
-- Fixture: three students, products, a quiz, a coupon
-- ---------------------------------------------------------------------------
insert into auth.users (id, email, instance_id, aud, role) values
  ('10000000-0000-0000-0000-000000000001', 'ana@test.ph',   '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated'),
  ('10000000-0000-0000-0000-000000000002', 'ben@test.ph',   '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated'),
  ('10000000-0000-0000-0000-000000000003', 'cora@test.ph',  '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated'),
  ('10000000-0000-0000-0000-000000000009', 'rehinaneel@gmail.com', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated');

select public.complete_signup('10000000-0000-0000-0000-000000000001', 'Ana', '09170000001',
  array['terms_refund','privacy','public_leaderboard'], 'v1', null);
select public.complete_signup('10000000-0000-0000-0000-000000000002', 'Ben', '09170000002',
  array['terms_refund','privacy','public_leaderboard'], 'v1',
  (select ref_code from public.profiles where id = '10000000-0000-0000-0000-000000000001'));
select public.complete_signup('10000000-0000-0000-0000-000000000003', 'Cora', '09170000003',
  array['terms_refund','privacy','public_leaderboard'], 'v1', null);

insert into public.products (id, slug, type, subject, title, price_php, status, access_mode, attempts_per_purchase) values
  ('20000000-0000-0000-0000-000000000001', 't-mock',     'mock',     'ALL', 'Full Mock Board', 49, 'published', 'attempts', 2),
  ('20000000-0000-0000-0000-000000000002', 't-material', 'material', 'A',   'Subject A Reviewer', 49, 'published', 'exam_date', null),
  ('20000000-0000-0000-0000-000000000003', 't-quiz',     'quiz',     'B',   'Subject B Quiz Pack', 19, 'published', 'attempts', 2);
insert into public.quizzes (id, slug, title, subject, time_limit_sec, status) values
  ('30000000-0000-0000-0000-000000000001', 't-mock-quiz', 'Full Mock Board', 'ALL', 600, 'published');
insert into public.pack_quizzes (product_id, quiz_id) values
  ('20000000-0000-0000-0000-000000000001', '30000000-0000-0000-0000-000000000001');
insert into public.questions (id, quiz_id, question_number, question_text, options, correct_index, subject, status) values
  ('40000000-0000-0000-0000-000000000001', '30000000-0000-0000-0000-000000000001', 1, 'Q1', '["a","b","c","d"]', 1, 'A', 'published'),
  ('40000000-0000-0000-0000-000000000002', '30000000-0000-0000-0000-000000000001', 2, 'Q2', '["a","b","c","d"]', 2, 'B', 'published');
insert into public.coupons (id, code, type, value, usage_limit) values
  ('50000000-0000-0000-0000-000000000001', 'ALE2027', 'percent', 10, 1000),
  ('50000000-0000-0000-0000-000000000002', 'LASTONE', 'fixed', 5, 1);

-- ---------------------------------------------------------------------------
-- 1. Webhook delivered twice -> 1 enrollment, 1 coupon use, 1 reward
-- ---------------------------------------------------------------------------
do $$
declare
  v_order jsonb;
  v_id    uuid;
  r1 jsonb; r2 jsonb;
begin
  v_order := public.create_order('10000000-0000-0000-0000-000000000002',
    '20000000-0000-0000-0000-000000000001', 'gcash', 'ALE2027', null, true);
  v_id := (v_order->>'order_id')::uuid;
  perform pg_temp.check('1. coupon 10% of 49 rounds to 5, total 44', (v_order->>'total_php')::int = 44, v_order::text);
  perform pg_temp.check('1. referrer bound at signup is used', (v_order->>'referred')::boolean);
  perform public.attach_checkout(v_id, 'cs_test_1', 'https://checkout.test/1');

  if public.record_payment_event('evt_1', 'payment.paid', '{}', v_id) then
    r1 := public.apply_payment_paid(v_id, 44, 'PHP', 'pay_1', '{}');
  end if;
  if public.record_payment_event('evt_1', 'payment.paid', '{}', v_id) then
    r2 := public.apply_payment_paid(v_id, 44, 'PHP', 'pay_1', '{}');
  end if;
  perform pg_temp.check('1. second delivery of the same event is dropped', r2 is null);
  -- even a replay that bypasses event dedupe is a no-op
  r2 := public.apply_payment_paid(v_id, 44, 'PHP', 'pay_1', '{}');
  perform pg_temp.check('1. replayed paid -> already_paid', r2->>'outcome' = 'already_paid', r2::text);
  perform pg_temp.check('1. exactly one enrollment',
    (select count(*) from public.enrollments where order_id = v_id) = 1);
  perform pg_temp.check('1. exactly one coupon use',
    (select used_count from public.coupons where code = 'ALE2027') = 1
    and (select reserved_count from public.coupons where code = 'ALE2027') = 0);
  perform pg_temp.check('1. exactly one ₱9 reward + ledger row',
    (select count(*) from public.referrals where order_id = v_id) = 1
    and (select count(*) from public.balance_ledger where source = 'referral'
          and ref_id = (select id from public.referrals where order_id = v_id)) = 1);
  perform pg_temp.check('1. receipt E2 queued once',
    (select count(*) from public.outbox where dedupe_key = 'E2:' || v_id) = 1);
end $$;

-- 1b. Amount mismatch -> on_hold + incident, no access
do $$
declare v_id uuid; r jsonb;
begin
  v_id := (public.create_order('10000000-0000-0000-0000-000000000003',
            '20000000-0000-0000-0000-000000000001', 'gcash', null, null, true)->>'order_id')::uuid;
  r := public.apply_payment_paid(v_id, 40, 'PHP', 'pay_mismatch', '{}');
  perform pg_temp.check('1b. amount ≠ total -> on_hold, not fulfilled',
    r->>'outcome' = 'amount_mismatch'
    and (select status from public.orders where id = v_id) = 'on_hold'
    and not exists (select 1 from public.enrollments where order_id = v_id), r::text);
  -- 2b. the admin manual fulfil needs a reason
  perform pg_temp.check('2b. manual fulfil without reason refused',
    pg_temp.try(format('select public.fulfil_order(%L, %L, %L)', v_id, '10000000-0000-0000-0000-000000000009', '')) = 'REASON_REQUIRED');
  r := public.fulfil_order(v_id, '10000000-0000-0000-0000-000000000009', 'Verified ₱49 in PayMongo');
  perform pg_temp.check('2b. manual fulfil with reason grants access + audit',
    r->>'outcome' = 'fulfilled'
    and exists (select 1 from public.audit_log where action = 'manual_fulfil'), r::text);
end $$;

-- ---------------------------------------------------------------------------
-- 3 + 4. Bank deposits: double approve is a no-op; underpaid can't approve,
-- rejecting credits the amount received.
-- ---------------------------------------------------------------------------
do $$
declare v_id uuid; v_dep uuid; r jsonb; v_sha text := repeat('a', 64);
begin
  v_id := (public.create_order('10000000-0000-0000-0000-000000000001',
            '20000000-0000-0000-0000-000000000003', 'bank', null, null, true)->>'order_id')::uuid;
  v_dep := (public.submit_bank_proof('10000000-0000-0000-0000-000000000001', v_id, 'bdo', 19,
             'REF-1', 'proofs/x.jpg', v_sha)->>'deposit_id')::uuid;
  perform pg_temp.check('3. order pending_approval after proof',
    (select status from public.orders where id = v_id) = 'pending_approval');
  r := public.approve_deposit(v_dep, '10000000-0000-0000-0000-000000000009');
  perform pg_temp.check('3. first approve fulfils', (r->>'noop')::boolean = false, r::text);
  r := public.approve_deposit(v_dep, '10000000-0000-0000-0000-000000000009');
  perform pg_temp.check('3. second approve is a no-op', (r->>'noop')::boolean = true, r::text);
  perform pg_temp.check('3. still one enrollment',
    (select count(*) from public.enrollments where order_id = v_id) = 1);
end $$;

do $$
declare v_id uuid; v_dep uuid; r jsonb; v_before int;
begin
  v_id := (public.create_order('10000000-0000-0000-0000-000000000003',
            '20000000-0000-0000-0000-000000000002', 'bank', null, null, true)->>'order_id')::uuid;
  v_dep := (public.submit_bank_proof('10000000-0000-0000-0000-000000000003', v_id, 'bpi', 40,
             'REF-2', 'proofs/y.jpg', repeat('b', 64))->>'deposit_id')::uuid;
  v_before := public.balance_of('10000000-0000-0000-0000-000000000003');
  perform pg_temp.check('4. ₱40 for ₱49: approve impossible',
    pg_temp.try(format('select public.approve_deposit(%L, %L)', v_dep, '10000000-0000-0000-0000-000000000009')) = 'DEPOSIT_UNDERPAID');
  r := public.reject_deposit(v_dep, '10000000-0000-0000-0000-000000000009', 'Deposit was ₱9 short');
  perform pg_temp.check('4. reject credits ₱40 to the balance',
    public.balance_of('10000000-0000-0000-0000-000000000003') = v_before + 40
    and (select status from public.orders where id = v_id) = 'awaiting_proof'
    and exists (select 1 from public.outbox where dedupe_key = 'E12:' || v_dep), r::text);

  -- overpaid: approve + credit the extra
  v_dep := (public.submit_bank_proof('10000000-0000-0000-0000-000000000003', v_id, 'bpi', 60,
             'REF-3', 'proofs/z.jpg', repeat('c', 64))->>'deposit_id')::uuid;
  r := public.approve_deposit(v_dep, '10000000-0000-0000-0000-000000000009');
  perform pg_temp.check('4b. overpaid ₱60 for ₱49: approve + ₱11 credit',
    (r->>'credit')::int = 11
    and public.balance_of('10000000-0000-0000-0000-000000000003') = v_before + 40 + 11, r::text);
end $$;

-- ---------------------------------------------------------------------------
-- 5. Coupon with 1 use left: the second checkout can't get it
-- ---------------------------------------------------------------------------
do $$
begin
  perform public.create_order('10000000-0000-0000-0000-000000000001',
    '20000000-0000-0000-0000-000000000001', 'gcash', 'LASTONE', null, true);
  perform pg_temp.check('5. second checkout: COUPON_UNAVAILABLE',
    pg_temp.try($q$select public.create_order('10000000-0000-0000-0000-000000000003',
      '20000000-0000-0000-0000-000000000003', 'gcash', 'LASTONE', null, true)$q$) = 'COUPON_UNAVAILABLE');
  perform public.expire_orders();
  update public.orders set expires_at = now() - interval '1 minute'
   where coupon_id = '50000000-0000-0000-0000-000000000002';
  perform public.expire_orders();
  perform pg_temp.check('5. expiry releases the reservation',
    (select reserved_count from public.coupons where code = 'LASTONE') = 0);
end $$;

-- ---------------------------------------------------------------------------
-- 6 + 7. Attempts: closing the browser -> auto-submit at ends_at; attempt 2
-- of 2 ends the enrollment.
-- ---------------------------------------------------------------------------
do $$
declare a jsonb; r jsonb; v_aid uuid;
begin
  -- Ben owns the mock from test 1.
  a := public.start_attempt('10000000-0000-0000-0000-000000000002', '30000000-0000-0000-0000-000000000001');
  v_aid := (a->>'attempt_id')::uuid;
  perform public.save_answers('10000000-0000-0000-0000-000000000002', v_aid,
    '[{"question_id":"40000000-0000-0000-0000-000000000001","choice":1,"flagged":false}]');
  perform pg_temp.check('8b. answer keys never in the start payload', a::text !~ 'correct');
  -- "close the browser": the timer runs out on the server
  update public.attempts set ends_at = now() - interval '1 minute' where id = v_aid;
  perform pg_temp.check('6. saving after ends_at is refused',
    pg_temp.try(format($q$select public.save_answers(%L, %L, '[]')$q$,
      '10000000-0000-0000-0000-000000000002', v_aid)) = 'ATTEMPT_CLOSED');
  perform public.auto_submit_due();
  perform pg_temp.check('6. auto-submitted with the saved answer graded',
    (select status = 'submitted' and auto_submitted and score = 1 and total = 2
       from public.attempts where id = v_aid));
  perform pg_temp.check('6. E10 (1 attempt left) queued',
    exists (select 1 from public.outbox where template = 'E10'));

  a := public.start_attempt('10000000-0000-0000-0000-000000000002', '30000000-0000-0000-0000-000000000001');
  perform pg_temp.check('7. starting attempt 2 of 2 ends the enrollment',
    (select status from public.enrollments
      where user_id = '10000000-0000-0000-0000-000000000002'
        and product_id = '20000000-0000-0000-0000-000000000001'
      order by created_at desc limit 1) = 'ended');
  perform pg_temp.check('7. resume returns the same open attempt',
    (public.start_attempt('10000000-0000-0000-0000-000000000002',
       '30000000-0000-0000-0000-000000000001')->>'attempt_id') = a->>'attempt_id');
  r := public.submit_attempt((a->>'attempt_id')::uuid, '10000000-0000-0000-0000-000000000002', false);
  perform pg_temp.check('7. submit is idempotent',
    public.submit_attempt((a->>'attempt_id')::uuid, '10000000-0000-0000-0000-000000000002', false) = r);
  perform pg_temp.check('7. no third attempt: ATTEMPTS_USED',
    pg_temp.try($q$select public.start_attempt('10000000-0000-0000-0000-000000000002',
      '30000000-0000-0000-0000-000000000001')$q$) = 'ATTEMPTS_USED');
  perform pg_temp.check('7. can buy 2 more once both are used',
    pg_temp.try($q$select public.create_order('10000000-0000-0000-0000-000000000002',
      '20000000-0000-0000-0000-000000000001', 'gcash', null, null, true)$q$) = 'OK');
end $$;

-- ---------------------------------------------------------------------------
-- 8. Buying an owned active product -> ALREADY_OWNED
-- ---------------------------------------------------------------------------
select pg_temp.check('8. ALREADY_OWNED',
  pg_temp.try($q$select public.create_order('10000000-0000-0000-0000-000000000001',
    '20000000-0000-0000-0000-000000000003', 'gcash', null, null, true)$q$) = 'ALREADY_OWNED');

-- ---------------------------------------------------------------------------
-- 9. Payout: ₱99 rejected; ₱108 succeeds once; double click -> no second
-- ---------------------------------------------------------------------------
do $$
begin
  insert into public.balance_ledger (user_id, amount_php, source, note)
  values ('10000000-0000-0000-0000-000000000001', 99 - public.balance_of('10000000-0000-0000-0000-000000000001'), 'adjustment', 'test');
  perform pg_temp.check('9. ₱99 -> BELOW_THRESHOLD',
    pg_temp.try($q$select public.request_payout('10000000-0000-0000-0000-000000000001')$q$) = 'BELOW_THRESHOLD');
  insert into public.balance_ledger (user_id, amount_php, source, note)
  values ('10000000-0000-0000-0000-000000000001', 9, 'adjustment', 'test');
  perform pg_temp.check('9. ₱108 -> payout requested',
    (public.request_payout('10000000-0000-0000-0000-000000000001')->>'amount')::int = 108);
  perform pg_temp.check('9. double click -> PAYOUT_PENDING, one payout',
    pg_temp.try($q$select public.request_payout('10000000-0000-0000-0000-000000000001')$q$) = 'PAYOUT_PENDING'
    and (select count(*) from public.payouts where user_id = '10000000-0000-0000-0000-000000000001') = 1);
  perform pg_temp.check('9. balance locked to 0',
    public.balance_of('10000000-0000-0000-0000-000000000001') = 0);
end $$;

-- ---------------------------------------------------------------------------
-- 10. One active session
-- ---------------------------------------------------------------------------
do $$
declare s jsonb;
begin
  s := public.start_session('10000000-0000-0000-0000-000000000003', false, 'Chrome', 'Makati');
  perform pg_temp.check('10. first login gets a session', (s->>'ok')::boolean);
  perform pg_temp.check('10. second login blocked',
    public.start_session('10000000-0000-0000-0000-000000000003', false, 'Safari', 'QC')->>'code' = 'SESSION_ACTIVE');
  update public.sessions set last_seen_at = now() - interval '31 minutes'
   where id = (s->>'session_id')::uuid;
  perform pg_temp.check('10. allowed 30 min after the last heartbeat',
    (public.start_session('10000000-0000-0000-0000-000000000003', false, 'Safari', 'QC')->>'ok')::boolean);
  perform pg_temp.check('10. old session no longer passes a heartbeat',
    not public.touch_session('10000000-0000-0000-0000-000000000003', (s->>'session_id')::uuid));
end $$;

-- ---------------------------------------------------------------------------
-- 11. Refunding a duplicate voids the ₱9 and keeps access from the original
-- ---------------------------------------------------------------------------
do $$
declare v_dup uuid; r jsonb; v_bal int;
begin
  -- Ben (referred by Ana) pays twice: the new mock order from test 7 is
  -- paid, then a second order for the same product is paid too.
  perform public.apply_payment_paid(id, total_php, 'PHP', 'pay_ben_2', '{}')
     from public.orders
    where user_id = '10000000-0000-0000-0000-000000000002' and status = 'created';
  insert into public.orders (user_id, product_id, status, price_php, total_php, referrer_user_id,
                             access_snapshot, method, expires_at)
  values ('10000000-0000-0000-0000-000000000002', '20000000-0000-0000-0000-000000000001',
          'awaiting_payment', 49, 49, '10000000-0000-0000-0000-000000000001',
          '{"access_mode":"attempts","attempts":2,"title":"Full Mock Board"}', 'gcash', now() + interval '1 hour')
  returning id into v_dup;
  r := public.apply_payment_paid(v_dup, 49, 'PHP', 'pay_ben_dup', '{}');
  perform pg_temp.check('11. duplicate charge opens an incident, no second enrollment',
    (r->>'duplicate')::boolean
    and (select count(*) from public.enrollments
          where user_id = '10000000-0000-0000-0000-000000000002' and status = 'active') = 1, r::text);
  v_bal := public.balance_of('10000000-0000-0000-0000-000000000001');
  r := public.refund_order(v_dup, '10000000-0000-0000-0000-000000000009', 'Charged twice');
  perform pg_temp.check('11. refund voids the ₱9 reward',
    (select status from public.referrals where order_id = v_dup) = 'void'
    and public.balance_of('10000000-0000-0000-0000-000000000001') = v_bal - 9, r::text);
  perform pg_temp.check('11. access from the original order is kept',
    not (r->>'enrollment_revoked')::boolean
    and (select count(*) from public.enrollments
          where user_id = '10000000-0000-0000-0000-000000000002' and status = 'active') = 1);
end $$;

-- ---------------------------------------------------------------------------
-- 12. Changing exam_date moves active material expiries; prices unchanged
-- ---------------------------------------------------------------------------
do $$
declare v_id uuid; r jsonb; v_price int;
begin
  v_id := (public.create_order('10000000-0000-0000-0000-000000000001',
            '20000000-0000-0000-0000-000000000002', 'gcash', null, null, true)->>'order_id')::uuid;
  perform public.apply_payment_paid(v_id, 49, 'PHP', 'pay_mat', '{}');
  update public.products set price_php = 59 where id = '20000000-0000-0000-0000-000000000002';
  r := public.set_exam_date('10000000-0000-0000-0000-000000000009', date '2027-06-20');
  perform pg_temp.check('12. material expiry follows the new exam date',
    (select expires_at from public.enrollments where order_id = v_id)
      = ((date '2027-06-21')::timestamp at time zone 'Asia/Manila'), r::text);
  perform pg_temp.check('12. existing order keeps its price',
    (select total_php from public.orders where id = v_id) = 49);
end $$;

-- ---------------------------------------------------------------------------
-- Work with us: one entry per email, 5 per IP per hour
-- ---------------------------------------------------------------------------
do $$
declare r1 jsonb; r2 jsonb; i int;
begin
  r1 := public.job_interest_submit('  Writer@Test.PH ', 'Ana', 'question_writer', null, '1.2.3.4');
  r2 := public.job_interest_submit('writer@test.ph', null, null, 'Licensed since 2019', '1.2.3.4');
  perform pg_temp.check('jobs. same email updates the one entry',
    (r1->>'new')::boolean and not (r2->>'new')::boolean and r1->>'id' = r2->>'id'
    and (select name = 'Ana' and message = 'Licensed since 2019' from public.job_interests where email = 'writer@test.ph'));
  perform pg_temp.check('jobs. invalid email refused',
    pg_temp.try($q$select public.job_interest_submit('not-an-email', null, null, null, '9.9.9.9')$q$) = 'EMAIL_INVALID');
  for i in 1..4 loop
    perform public.job_interest_submit('spam' || i || '@test.ph', null, null, null, '5.5.5.5');
  end loop;
  perform pg_temp.check('jobs. 6th submission from one IP within an hour refused',
    public.job_interest_submit('spam5@test.ph', null, null, null, '5.5.5.5') is not null
    and pg_temp.try($q$select public.job_interest_submit('spam6@test.ph', null, null, null, '5.5.5.5')$q$) = 'RATE_LIMITED');
  perform pg_temp.check('jobs. not readable by clients',
    not has_table_privilege('anon', 'public.job_interests', 'select')
    and not has_function_privilege('anon', 'public.job_interest_submit(text,text,text,text,text)', 'execute'));
end $$;

-- ---------------------------------------------------------------------------
-- Referral commission by product (0026): quiz ₱5, reviewer/mock ₱9, free or
-- ₱0 orders nothing; only on a confirmed payment
-- ---------------------------------------------------------------------------
do $$
declare v_id uuid;
begin
  insert into public.products (id, slug, type, subject, title, price_php, status, access_mode, attempts_per_purchase) values
    ('20000000-0000-0000-0000-000000000011', 't-quiz-a', 'quiz', 'A', 'Subject A Quiz Pack', 19, 'published', 'attempts', 2),
    ('20000000-0000-0000-0000-000000000012', 't-free',   'free', 'ALL', 'Free Diagnostic', 0, 'published', 'unlimited', null);

  perform pg_temp.check('ref. amounts per product type',
    public.referral_reward_for('20000000-0000-0000-0000-000000000011', 19) = 5
    and public.referral_reward_for('20000000-0000-0000-0000-000000000002', 49) = 9
    and public.referral_reward_for('20000000-0000-0000-0000-000000000001', 49) = 9
    and public.referral_reward_for('20000000-0000-0000-0000-000000000012', 0) = 0
    and public.referral_reward_for('20000000-0000-0000-0000-000000000002', 0) = 0);

  -- Ben was referred by Ana: an unpaid quiz order earns nothing, a paid one ₱5
  v_id := (public.create_order('10000000-0000-0000-0000-000000000002',
            '20000000-0000-0000-0000-000000000011', 'gcash', null, null, true)->>'order_id')::uuid;
  perform pg_temp.check('ref. no commission before payment',
    not exists (select 1 from public.referrals where order_id = v_id));
  perform public.apply_payment_paid(v_id, 19, 'PHP', 'pay_quiz_a', '{}');
  perform pg_temp.check('ref. paid quiz pack earns the referrer ₱5',
    (select amount_php from public.referrals where order_id = v_id) = 5
    and (select amount_php from public.balance_ledger where source = 'referral'
          and ref_id = (select id from public.referrals where order_id = v_id)) = 5);
end $$;

-- ---------------------------------------------------------------------------
-- Content pages (0025): hidden until the flag is on; save keeps 10 versions,
-- restore works, every write is audited
-- ---------------------------------------------------------------------------
do $$
declare
  v_admin uuid := '10000000-0000-0000-0000-000000000009';
  v_n_anon int; v_ver bigint; v_audit int; r jsonb; i int;
begin
  perform pg_temp.check('content. both pages seeded, flag defaults off',
    (select count(*) from public.content_pages where slug in ('ale-guide','ale-cheatsheet')) = 2
    and (select value from public.settings where key = 'content_pages_enabled') = 'off'
    and (select json->'calculatorPresets'->0->>'label' from public.content_pages where slug = 'ale-guide') = 'Passes');

  set local role anon;
  select count(*) into v_n_anon from public.content_pages;
  reset role;
  perform pg_temp.check('content. anon sees no page while the flag is off', v_n_anon = 0);

  update public.settings set value = 'on' where key = 'content_pages_enabled';
  set local role anon;
  select count(*) into v_n_anon from public.content_pages;
  reset role;
  perform pg_temp.check('content. anon reads the guide, not the cheat sheet row, once the flag is on', v_n_anon = 1);
  perform pg_temp.check('cheat. public half has no B/C facts or recap',
    (select jsonb_array_length(j->'recap') = 0 and j::text not like '%weak in tension%' and j::text like '%Weighted average%'
       from (select public.cheat_sheet_public()->'json' j) x));
  update public.settings set value = 'off' where key = 'content_pages_enabled';
  perform pg_temp.check('cheat. nothing public while the flag is off', public.cheat_sheet_public() is null);
  perform set_config('request.jwt.claim.sub', '10000000-0000-0000-0000-000000000003', true);
  perform set_config('request.jwt.claims', '{"sub":"10000000-0000-0000-0000-000000000003"}', true);
  delete from public.attempts where user_id = '10000000-0000-0000-0000-000000000003';
  update public.enrollments set status = 'revoked' where user_id = '10000000-0000-0000-0000-000000000003';
  perform pg_temp.check('cheat. no enrollment, no full sheet',
    pg_temp.try('select public.cheat_sheet_full()') = 'NO_ACCESS');
  insert into public.enrollments (user_id, product_id, source, access_mode, expires_at)
  values ('10000000-0000-0000-0000-000000000003', '20000000-0000-0000-0000-000000000002', 'purchase', 'exam_date', now() + interval '1 day');
  perform pg_temp.check('cheat. a reviewer unlocks the full sheet',
    public.cheat_sheet_full()::text like '%weak in tension%');
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);
  perform pg_temp.check('cheat. 13 pesos, draft, no commission',
    (select price_php = 13 and status = 'draft' and public.referral_reward_for(id, 13) = 0
       from public.products where slug = 'ale-cheat-sheet'));

  select count(*) into v_audit from public.audit_log where area = 'content';
  for i in 1..12 loop
    r := public.content_page_save('ale-cheatsheet',
           (select json from public.content_pages where slug = 'ale-cheatsheet') || jsonb_build_object('updated', '2026-' || i),
           v_admin, 'admin@test.ph');
  end loop;
  perform pg_temp.check('content. 12 saves keep only the 10 newest versions, each audited',
    (select count(*) from public.content_page_versions where slug = 'ale-cheatsheet') = 10
    and (select count(*) from public.audit_log where area = 'content') = v_audit + 12
    and (select json->>'updated' from public.content_pages where slug = 'ale-cheatsheet') = '2026-12');

  select id into v_ver from public.content_page_versions
   where slug = 'ale-cheatsheet' and json->>'updated' = '2026-5';
  r := public.content_page_restore(v_ver, v_admin, 'admin@test.ph');
  perform pg_temp.check('content. restore brings back the version and archives the current one',
    (select json->>'updated' from public.content_pages where slug = 'ale-cheatsheet') = '2026-5'
    and exists (select 1 from public.content_page_versions where slug = 'ale-cheatsheet' and json->>'updated' = '2026-12')
    and (select action from public.audit_log where area = 'content' order by id desc limit 1) = 'content_page_restored');

  perform pg_temp.check('content. stale save and bad input refused',
    pg_temp.try($q$select public.content_page_save('ale-guide', '{}'::jsonb, null, null, '2000-01-01')$q$) = 'STALE_CONTENT'
    and pg_temp.try($q$select public.content_page_save('ale-guide', '[]'::jsonb, null, null)$q$) = 'CONTENT_INVALID'
    and pg_temp.try($q$select public.content_page_save('nope', '{}'::jsonb, null, null)$q$) = 'CONTENT_NOT_FOUND'
    and pg_temp.try($q$select public.content_page_restore(-1, null, null)$q$) = 'VERSION_NOT_FOUND');

  perform pg_temp.check('content. no client write path',
    not has_table_privilege('anon', 'public.content_pages', 'update')
    and not has_table_privilege('authenticated', 'public.content_pages', 'insert')
    and not has_table_privilege('anon', 'public.content_page_versions', 'select')
    and not has_function_privilege('authenticated', 'public.content_page_save(text,jsonb,uuid,text,timestamptz,text,jsonb)', 'execute'));
end $$;

-- ---------------------------------------------------------------------------
-- Admin portal: courses, questions and site text (0029, BACKEND_RULES §1, §8, §11)
-- ---------------------------------------------------------------------------
-- create a quiz course
select public.admin_course_save('10000000-0000-0000-0000-000000000009'::uuid, null, '{"type":"quiz","subject":"A","title":"Subject A Quiz Pack","price_php":"19","time_limit_min":"30","includes":["Explanations"]}')->>'id' as qid \gset
select pg_temp.check('quiz course created with its quiz + pack', (select count(*) from products where id=:'qid'::uuid and type='quiz' and status='draft' and access_mode='attempts' and attempts_per_purchase=2)=1
  and (select count(*) from pack_quizzes where product_id=:'qid'::uuid)=1
  and (select time_limit_sec from quizzes where id=public.admin_course_quiz(:'qid'::uuid))=1800);
select pg_temp.check('slug auto + unique', (select slug from products where id=:'qid'::uuid)='subject-a-quiz-pack');
select pg_temp.check('validation refuses bad input',
  pg_temp.try('select public.admin_course_save(''10000000-0000-0000-0000-000000000009'',null,''{"type":"quiz","subject":"A","title":"ab","price_php":"19","time_limit_min":"5"}'')')='TITLE_INVALID'
  and pg_temp.try('select public.admin_course_save(''10000000-0000-0000-0000-000000000009'',null,''{"type":"quiz","subject":"ALL","title":"Okay title","price_php":"19","time_limit_min":"5"}'')')='SUBJECT_INVALID'
  and pg_temp.try('select public.admin_course_save(''10000000-0000-0000-0000-000000000009'',null,''{"type":"quiz","subject":"A","title":"Okay title","price_php":"0","time_limit_min":"5"}'')')='PRICE_INVALID'
  and pg_temp.try('select public.admin_course_save(''10000000-0000-0000-0000-000000000009'',null,''{"type":"quiz","subject":"A","title":"Okay title","price_php":"19","time_limit_min":"0"}'')')='TIME_INVALID'
  and pg_temp.try('select public.admin_course_save(''10000000-0000-0000-0000-000000000009'',null,''{"type":"bundle","subject":"A","title":"Okay title","price_php":"19"}'')')='TYPE_INVALID');
select pg_temp.check('publish needs questions', pg_temp.try('select public.admin_course_set_status(''10000000-0000-0000-0000-000000000009'','''||:'qid'||''',''published'')')='NEEDS_QUESTIONS');

-- questions
select public.admin_question_save('10000000-0000-0000-0000-000000000009'::uuid, :'qid'::uuid, null, '{"text":"Who designed the Parthenon?","options":["Iktinos","Phidias","Vitruvius"],"correct_index":"0","explanation":"Iktinos and Kallikrates.","topic":"History"}')->>'id' as q1 \gset
select pg_temp.check('question added published, numbered 1', (select count(*) from questions where id=:'q1'::uuid and question_number=1 and status='published' and subject='A' and correct_index=0 and options='["Iktinos", "Phidias", "Vitruvius"]'::jsonb)=1);
select pg_temp.check('question validation',
  pg_temp.try('select public.admin_question_save(''10000000-0000-0000-0000-000000000009'','''||:'qid'||''',null,''{"text":"Hi","options":["a","b"],"correct_index":"0"}'')')='QUESTION_TEXT'
  and pg_temp.try('select public.admin_question_save(''10000000-0000-0000-0000-000000000009'','''||:'qid'||''',null,''{"text":"A real question?","options":["a"],"correct_index":"0"}'')')='QUESTION_OPTIONS'
  and pg_temp.try('select public.admin_question_save(''10000000-0000-0000-0000-000000000009'','''||:'qid'||''',null,''{"text":"A real question?","options":["a","A "],"correct_index":"0"}'')')='QUESTION_SAME_OPTIONS'
  and pg_temp.try('select public.admin_question_save(''10000000-0000-0000-0000-000000000009'','''||:'qid'||''',null,''{"text":"A real question?","options":["a","b"],"correct_index":"2"}'')')='QUESTION_ANSWER'
  and pg_temp.try('select public.admin_question_save(''10000000-0000-0000-0000-000000000009'','''||:'qid'||''',null,''{"text":"A real question?","options":["a","b"]}'')')='QUESTION_ANSWER');
select pg_temp.try('select public.admin_course_set_status(''10000000-0000-0000-0000-000000000009'','''||:'qid'||''',''published'')') as pub \gset
select pg_temp.check('publish works now and publishes the quiz', :'pub'='OK'
  and (select status from products where id=:'qid'::uuid)='published' and (select status from quizzes where id=public.admin_course_quiz(:'qid'::uuid))='published');

-- edit creates a version; a past attempt keeps the old row
select pg_temp.check('student cannot attempt without access', pg_temp.try('select public.start_attempt(''10000000-0000-0000-0000-000000000002'', public.admin_course_quiz('''||:'qid'||'''))') in ('NO_ACCESS','ATTEMPTS_USED'));
select public.admin_question_save('10000000-0000-0000-0000-000000000009'::uuid, :'qid'::uuid, :'q1'::uuid, '{"text":"Who designed the Parthenon (edited)?","options":["Iktinos","Phidias"],"correct_index":"0"}')->>'id' as q1b \gset
select pg_temp.check('edit archives the old version and keeps the number',
  (select status from questions where id=:'q1'::uuid)='archived'
  and (select version from questions where id=:'q1b'::uuid)=2
  and (select lineage_id from questions where id=:'q1b'::uuid)=(select lineage_id from questions where id=:'q1'::uuid)
  and (select question_number from questions where id=:'q1b'::uuid)=1
  and (select status from questions where id=:'q1b'::uuid)='published');
select pg_temp.check('cannot remove the last live question of a live course',
  pg_temp.try('select public.admin_question_remove(''10000000-0000-0000-0000-000000000009'','''||:'qid'||''','''||:'q1b'||''')')='LAST_QUESTION'
  and (select status from questions where id=:'q1b'::uuid)='published');

-- import
select public.admin_questions_import('10000000-0000-0000-0000-000000000009'::uuid, :'qid'::uuid, '[{"text":"Valid question one?","options":["a","b"],"correct_index":"1"},{"text":"no","options":["a","b"],"correct_index":"0"},{"text":"Valid question two?","options":["x","y","z"],"correct_index":"2"}]') as imp \gset
select pg_temp.check('import adds valid rows as drafts and lists the rest', (:'imp'::jsonb->>'added')='2' and (:'imp'::jsonb->'rejected')=('[{"row":2,"reason":"QUESTION_TEXT"}]')::jsonb
  and (select count(*) from questions where quiz_id=public.admin_course_quiz(:'qid'::uuid) and status='draft')=2);
select public.admin_questions_publish('10000000-0000-0000-0000-000000000009'::uuid, :'qid'::uuid)->>'published' as np \gset
select pg_temp.check('publish drafts', :'np'='2'
  and (select count(*) from questions where quiz_id=public.admin_course_quiz(:'qid'::uuid) and status='published')=3);
select pg_temp.check('import limits', pg_temp.try('select public.admin_questions_import(''10000000-0000-0000-0000-000000000009'','''||:'qid'||''',''[]'')')='IMPORT_EMPTY');

-- material course needs a file
select public.admin_course_save('10000000-0000-0000-0000-000000000009'::uuid, null, '{"type":"material","subject":"B","title":"Subject B Reviewer","price_php":"49"}')->>'id' as mid \gset
select pg_temp.check('material has no quiz and needs a file',
  public.admin_course_quiz(:'mid'::uuid) is null
  and (select access_mode from products where id=:'mid'::uuid)='exam_date'
  and pg_temp.try('select public.admin_course_set_status(''10000000-0000-0000-0000-000000000009'','''||:'mid'||''',''published'')')='NEEDS_FILE');
select pg_temp.try('select public.admin_course_media(''10000000-0000-0000-0000-000000000009'','''||:'mid'||''',''file'',''../secret.pdf'')') as m1,
       pg_temp.try('select public.admin_course_media(''10000000-0000-0000-0000-000000000009'','''||:'mid'||''',''file'','''||:'mid'||'/reviewer.pdf'',12)') as m2 \gset
select pg_temp.check('upload path must be inside the course folder',
  :'m1'='FILE_INVALID' and :'m2'='OK' and (select material_pages from products where id=:'mid'::uuid)=12);
select pg_temp.check('material publishes with a file', pg_temp.try('select public.admin_course_set_status(''10000000-0000-0000-0000-000000000009'','''||:'mid'||''',''published'')')='OK');

-- mock forces ALL; free forces price 0
select public.admin_course_save('10000000-0000-0000-0000-000000000009'::uuid, null, '{"type":"mock","subject":"A","title":"Full Mock Board","price_php":"49","time_limit_min":"300"}')->>'id' as kid \gset
select public.admin_course_save('10000000-0000-0000-0000-000000000009'::uuid, null, '{"type":"free","subject":"A","title":"Free Diagnostic","price_php":"49","time_limit_min":"0"}')->>'id' as fid \gset
select pg_temp.check('mock is ALL subjects; free is 0 and unlimited',
  (select subject from products where id=:'kid'::uuid)='ALL'
  and (select price_php from products where id=:'fid'::uuid)=0
  and (select access_mode from products where id=:'fid'::uuid)='unlimited');
select pg_temp.check('a mock question needs its own subject',
  pg_temp.try('select public.admin_question_save(''10000000-0000-0000-0000-000000000009'','''||:'kid'||''',null,''{"text":"A mock question?","options":["a","b"],"correct_index":"0"}'')')='QUESTION_SUBJECT'
  and pg_temp.try('select public.admin_question_save(''10000000-0000-0000-0000-000000000009'','''||:'kid'||''',null,''{"text":"A mock question?","options":["a","b"],"correct_index":"0","subject":"B"}'')')='OK');

-- delete rules
select pg_temp.try('select public.admin_course_delete(''10000000-0000-0000-0000-000000000009'','''||:'qid'||''')') as d1,
       pg_temp.try('select public.admin_course_delete(''10000000-0000-0000-0000-000000000009'','''||:'fid'||''')') as d2 \gset
select pg_temp.check('live course cannot be deleted; unused draft can',
  :'d1'='COURSE_IS_LIVE' and :'d2'='OK' and (select count(*) from products where id=:'fid'::uuid)=0);
select pg_temp.check('cheat sheet cannot be published until checkout works',
  pg_temp.try('select public.admin_course_set_status(''10000000-0000-0000-0000-000000000009'',(select id from products where slug=''ale-cheat-sheet''),''published'')')='CHECKOUT_NOT_READY');

-- a course with students cannot be deleted
insert into public.orders (user_id, product_id, price_php, total_php, status, access_snapshot)
 values ('10000000-0000-0000-0000-000000000002', :'kid'::uuid, 49, 49, 'created', '{}');
select pg_temp.check('a course with an order cannot be deleted', pg_temp.try('select public.admin_course_delete(''10000000-0000-0000-0000-000000000009'','''||:'kid'||''')')='COURSE_IN_USE');

-- list + settings + audit
select public.admin_courses_list() as lst \gset
select pg_temp.check('list reports counts and subjects', jsonb_array_length(:'lst'::jsonb->'courses') >= 4
  and (:'lst'::jsonb->'subjects')='["A","B","C"]'::jsonb and (:'lst'::jsonb->>'students')::int >= 3
  and (select (c->>'live_questions')::int from jsonb_array_elements(:'lst'::jsonb->'courses') c where c->>'id'=:'qid')=3);
select pg_temp.try('select public.admin_site_setting(''10000000-0000-0000-0000-000000000009'',''contact_email'',''nope'')') as s1,
       pg_temp.try('select public.admin_site_setting(''10000000-0000-0000-0000-000000000009'',''quiz_attempts'',''9'')') as s2,
       pg_temp.try('select public.admin_site_setting(''10000000-0000-0000-0000-000000000009'',''announcement_banner'',''Enrolment is open'')') as s3 \gset
select pg_temp.check('site settings validated and audited',
  :'s1'='EMAIL_INVALID' and :'s2'='SETTING_INVALID' and :'s3'='OK'
  and (select value from settings where key='announcement_banner')='Enrolment is open');
select pg_temp.check('every change is audited with the actor email',
  (select count(*) from audit_log where area in ('courses','questions') and actor_email='rehinaneel@gmail.com')>=10
  and (select count(*) from audit_log where action='course_published')=2);
select pg_temp.check('clients cannot call the admin functions',
  not has_function_privilege('authenticated','public.admin_course_save(uuid,uuid,jsonb)','execute')
  and not has_function_privilege('anon','public.admin_courses_list()','execute'));


-- ---------------------------------------------------------------------------
-- Admin team (0030)
-- ---------------------------------------------------------------------------
update public.admins set role = 'owner', must_change = false, password_set_at = now() where email = 'rehinaneel@gmail.com';
do $$
declare
  o uuid := '10000000-0000-0000-0000-000000000009';
  b uuid := '10000000-0000-0000-0000-000000000002';
  g jsonb;
begin
  perform pg_temp.check('team. only the owner can manage',
    pg_temp.try(format('select public.admin_team_prepare(%L, ''x@y.ph'', true)', b)) = 'OWNER_ONLY'
    and pg_temp.try(format('select public.admin_team_list(%L)', b)) = 'OWNER_ONLY'
    and pg_temp.try(format('select public.admin_team_remove(%L, ''rehinaneel@gmail.com'')', b)) = 'OWNER_ONLY');
  perform public.admin_team_prepare(o, ' BEN@test.ph ', true);
  g := public.admin_gate(b);
  perform pg_temp.check('team. added admin is not ready before a password', g->>'ready' = 'false' and g->>'must_change' = 'true');
  perform public.admin_team_activate(o, 'ben@test.ph');
  g := public.admin_gate(b);
  perform pg_temp.check('team. temporary password must be changed', g->>'ready' = 'true' and g->>'must_change' = 'true' and g->>'role' = 'admin');
  perform public.admin_password_changed(b, null);
  perform pg_temp.check('team. own password clears it', public.admin_gate(b)->>'must_change' = 'false');
  perform pg_temp.check('team. an admin still cannot manage', pg_temp.try(format('select public.admin_team_list(%L)', b)) = 'OWNER_ONLY');
  perform pg_temp.check('team. owner is protected, duplicates refused',
    pg_temp.try(format('select public.admin_team_remove(%L, ''rehinaneel@gmail.com'')', o)) = 'OWNER_PROTECTED'
    and pg_temp.try(format('select public.admin_team_prepare(%L, ''rehinaneel@gmail.com'', false)', o)) = 'OWNER_PROTECTED'
    and pg_temp.try(format('select public.admin_team_prepare(%L, ''ben@test.ph'', true)', o)) = 'ALREADY_ADMIN'
    and pg_temp.try(format('select public.admin_team_prepare(%L, ''nope'', true)', o)) = 'EMAIL_INVALID'
    and pg_temp.try('insert into public.admins (email, role) values (''two@test.ph'', ''owner'')') like '%admins_one_owner_key%');
  perform public.admin_team_prepare(o, 'ben@test.ph', false);
  perform pg_temp.check('team. reset blocks until the new password is set', public.admin_gate(b)->>'ready' = 'false');
  perform public.admin_team_remove(o, 'ben@test.ph');
  perform pg_temp.check('team. removed admin is out and it is audited', public.admin_gate(b)->>'admin' = 'false' and not public.is_admin(b)
    and (select count(*) from public.audit_log where target = 'ben@test.ph' and action like 'admin_%') = 4);
  perform pg_temp.check('team. clients cannot call these',
    not has_function_privilege('authenticated', 'public.admin_gate(uuid)', 'execute')
    and not has_function_privilege('authenticated', 'public.admin_team_remove(uuid,text)', 'execute'));
end $$;

-- ---------------------------------------------------------------------------
-- Coupons (0031). rehinaneel@ is the owner at this point; ben is a student.
-- ---------------------------------------------------------------------------
do $$
declare
  o uuid := '10000000-0000-0000-0000-000000000009';
  b uuid := '10000000-0000-0000-0000-000000000002';
  c uuid := '10000000-0000-0000-0000-000000000003';
  p uuid := '20000000-0000-0000-0000-000000000003';
  v jsonb; v_id uuid; n int; r int;
begin
  perform pg_temp.check('coupon. only the owner manages codes',
    pg_temp.try(format('select public.admin_coupons_list(%L)', b)) = 'OWNER_ONLY'
    and pg_temp.try(format('select public.admin_coupon_save(%L, null, ''{"code":"X99","percent":10}'')', b)) = 'OWNER_ONLY'
    and pg_temp.try(format('select public.admin_coupon_active(%L, gen_random_uuid(), true)', b)) = 'OWNER_ONLY'
    and pg_temp.try(format('select public.admin_coupon_delete(%L, gen_random_uuid())', b)) = 'OWNER_ONLY');
  perform pg_temp.check('coupon. bad input refused',
    pg_temp.try(format('select public.admin_coupon_save(%L, null, ''{"code":"A B","percent":10}'')', o)) = 'COUPON_CODE'
    and pg_temp.try(format('select public.admin_coupon_save(%L, null, ''{"code":"OKAY","percent":101}'')', o)) = 'COUPON_PERCENT'
    and pg_temp.try(format('select public.admin_coupon_save(%L, null, ''{"code":"OKAY","percent":0}'')', o)) = 'COUPON_PERCENT'
    and pg_temp.try(format('select public.admin_coupon_save(%L, null, ''{"code":"OKAY","percent":5,"usage_limit":0}'')', o)) = 'COUPON_LIMIT'
    and pg_temp.try(format('select public.admin_coupon_save(%L, null, ''{"code":"OKAY","percent":5,"expires_on":"2020-01-01"}'')', o)) = 'COUPON_DATE'
    and pg_temp.try(format('select public.admin_coupon_save(%L, null, ''{"code":"OKAY","percent":5,"emails":["nope"]}'')', o)) = 'EMAIL_INVALID'
    and pg_temp.try(format('select public.admin_coupon_save(%L, null, ''{"code":"ale2027","percent":5}'')', o)) = 'COUPON_EXISTS');

  v := public.admin_coupon_save(o, null, '{"code":" free-test ","percent":100,"usage_limit":1,"expires_on":"2099-01-31","emails":[" BEN@test.ph "]}');
  v_id := (v->>'id')::uuid;
  perform pg_temp.check('coupon. saved, upper case, end date kept',
    v->>'code' = 'FREE-TEST' and (select x->>'expires_on' = '2099-01-31' and x->>'status' = 'on'
      from jsonb_array_elements(public.admin_coupons_list(o)) x where x->>'id' = v_id::text));
  perform pg_temp.check('coupon. only for the listed email',
    pg_temp.try(format('select public.coupon_quote(%L, %L, ''FREE-TEST'')', c, p)) = 'COUPON_INVALID'
    and pg_temp.try(format('select public.redeem_coupon(%L, %L, ''FREE-TEST'', true)', c, p)) = 'COUPON_INVALID');
  perform pg_temp.check('coupon. quote 19 -> 0', public.coupon_quote(b, p, ' free-test ')->>'total_php' = '0');
  perform pg_temp.check('coupon. a partial code cannot unlock',
    pg_temp.try(format('select public.redeem_coupon(%L, %L, ''ALE2027'', true)', b, p)) = 'COUPON_NOT_FREE');
  perform pg_temp.check('coupon. no code, no terms, no unlock',
    pg_temp.try(format('select public.redeem_coupon(%L, %L, '''', true)', b, p)) = 'COUPON_INVALID'
    and pg_temp.try(format('select public.redeem_coupon(%L, %L, ''FREE-TEST'', false)', b, p)) = 'TERMS_REQUIRED');
  perform pg_temp.check('coupon. a 100% code still cannot open a payment',
    pg_temp.try(format('select public.create_order(%L, %L, ''gcash'', ''FREE-TEST'', null, true)', b, p)) = 'COUPON_TOTAL_TOO_LOW');

  update public.enrollments set status = 'ended', ended_at = now() where user_id = b and product_id = p and status = 'active';
  select count(*) into r from public.referrals;
  perform public.redeem_coupon(b, p, 'free-test', true);
  select count(*) into n from public.enrollments where user_id = b and product_id = p and status = 'active' and attempts_allowed = 2;
  perform pg_temp.check('coupon. 100% unlocks, order paid at 0, no referral reward',
    n = 1 and (select count(*) from public.referrals) = r
    and exists (select 1 from public.orders where user_id = b and product_id = p and coupon_id = v_id
                and status = 'paid' and total_php = 0 and method = 'coupon'));
  perform pg_temp.check('coupon. second redeem: already owned; limit used up',
    pg_temp.try(format('select public.redeem_coupon(%L, %L, ''FREE-TEST'', true)', b, p)) = 'ALREADY_OWNED'
    and pg_temp.try(format('select public.coupon_quote(%L, %L, ''FREE-TEST'')', b, '20000000-0000-0000-0000-000000000001')) = 'COUPON_UNAVAILABLE'
    and (select used_count = 1 and reserved_count = 0 from public.coupons where id = v_id));
  perform pg_temp.check('coupon. used codes are kept, off codes refused',
    pg_temp.try(format('select public.admin_coupon_delete(%L, %L)', o, v_id)) = 'COUPON_USED');
  perform public.admin_coupon_save(o, v_id, '{"percent":100}');
  perform public.admin_coupon_active(o, v_id, false);
  perform pg_temp.check('coupon. switched off',
    pg_temp.try(format('select public.coupon_quote(%L, %L, ''FREE-TEST'')', b, p)) = 'COUPON_INVALID');
  for n in 1..20 loop perform public.coupon_try(c); end loop;
  perform pg_temp.check('coupon. 20 tries an hour', not public.coupon_try(c) and public.coupon_try(b));
  perform pg_temp.check('coupon. clients cannot call these',
    not has_function_privilege('authenticated', 'public.redeem_coupon(uuid,uuid,text,boolean)', 'execute')
    and not has_function_privilege('authenticated', 'public.coupon_quote(uuid,uuid,text)', 'execute')
    and not has_function_privilege('authenticated', 'public.admin_coupon_save(uuid,uuid,jsonb)', 'execute')
    and not has_table_privilege('authenticated', 'public.coupon_tries', 'select'));
end $$;

-- ---------------------------------------------------------------------------
-- Reviewer pages (0032)
-- ---------------------------------------------------------------------------
do $$
declare
  o uuid := '10000000-0000-0000-0000-000000000009';
  b uuid := '10000000-0000-0000-0000-000000000002';
  c uuid := '10000000-0000-0000-0000-000000000003';
  p uuid; v uuid; v2 uuid; j jsonb; i int;
begin
  insert into public.products (slug, type, subject, title, price_php, status, access_mode)
  values ('t-html', 'material', 'A', 'HTML', 49, 'published', 'exam_date') returning id into p;
  perform pg_temp.check('mat. no file yet: cannot open',
    pg_temp.try(format('select public.material_open(%L, ''t-html'')', b)) = 'MATERIAL_NOT_FOUND');
  v := (public.admin_material_start(o, p, 'm.html', 'p{}', 7)->>'version')::uuid;
  perform public.admin_material_put(v, (select jsonb_agg(jsonb_build_object('n', g, 'title', 'T' || g, 'html', '<p>' || g || '</p>', 'w', 1920, 'h', 1080)) from generate_series(1, 6) g));
  perform pg_temp.check('mat. an incomplete upload is refused',
    pg_temp.try(format('select public.admin_material_finish(%L, %L)', o, v)) = 'MATERIAL_INCOMPLETE');
  perform public.admin_material_put(v, '[{"n":7,"title":"T7","html":"<p>7</p>","w":1920,"h":1080}]');
  -- 0034: up to 30 MB of pages is accepted, more is refused
  v2 := (public.admin_material_start(o, p, 'big.html', '', 2)->>'version')::uuid;
  perform public.admin_material_put(v2, jsonb_build_array(jsonb_build_object('n', 1, 'html', repeat('x', 20 * 1024 * 1024), 'w', 1920, 'h', 1080)));
  perform pg_temp.check('mat. 20 MB of pages is accepted (0034)',
    (select count(*) = 1 from public.material_pages where version_id = v2));
  perform pg_temp.check('mat. over 30 MB of pages is refused (0034)',
    pg_temp.try(format('select public.admin_material_put(%L, %L)', v2,
      jsonb_build_array(jsonb_build_object('n', 2, 'html', repeat('x', 11 * 1024 * 1024), 'w', 1920, 'h', 1080)))) = 'MATERIAL_TOO_BIG');
  -- starting another upload drops the unfinished one, so v must be restarted
  v := (public.admin_material_start(o, p, 'm.html', 'p{}', 7)->>'version')::uuid;
  perform public.admin_material_put(v, (select jsonb_agg(jsonb_build_object('n', g, 'title', 'T' || g, 'html', '<p>' || g || '</p>', 'w', 1920, 'h', 1080)) from generate_series(1, 7) g));
  perform public.admin_material_finish(o, v);
  perform pg_temp.check('mat. finished upload is the current one',
    (select material_version = v and material_pages = 7 and material_path is not null from public.products where id = p));
  j := public.material_open(b, 't-html');
  perform pg_temp.check('mat. preview: 5 free, contents, copy ID, notice not accepted',
    j->>'access' = 'preview' and j->>'free_pages' = '5' and jsonb_array_length(j->'pages') = 7
    and j->>'copy_id' ~ '^AP-' and j->>'accepted' = 'false');
  perform pg_temp.check('mat. same copy ID next time, different for another student',
    public.material_open(b, 't-html')->>'copy_id' = j->>'copy_id' and public.material_open(c, 't-html')->>'copy_id' <> j->>'copy_id');
  perform pg_temp.check('mat. cover first, then the notice',
    public.material_page(b, p, 1)->>'html' = '<p>1</p>'
    and pg_temp.try(format('select public.material_page(%L, %L, 2)', b, p)) = 'NOTICE_REQUIRED');
  perform public.material_accept(b, p);
  perform pg_temp.check('mat. free pages end at 5',
    public.material_page(b, p, 5)->>'copy_id' = j->>'copy_id'
    and pg_temp.try(format('select public.material_page(%L, %L, 6)', b, p)) = 'NO_ACCESS');
  insert into public.enrollments (user_id, product_id, source, access_mode, expires_at) values (b, p, 'purchase', 'exam_date', now() + interval '1 day');
  perform pg_temp.check('mat. owner reads all, not beyond',
    public.material_page(b, p, 7)->>'n' = '7' and pg_temp.try(format('select public.material_page(%L, %L, 8)', b, p)) = 'PAGE_NOT_FOUND');
  update public.products set status = 'unpublished' where id = p;
  perform pg_temp.check('mat. hidden course: owners keep it, others lose the preview',
    public.material_page(b, p, 7)->>'n' = '7' and pg_temp.try(format('select public.material_page(%L, %L, 1)', c, p)) = 'MATERIAL_NOT_FOUND');
  update public.enrollments set expires_at = now() - interval '1 minute' where user_id = b and product_id = p;
  perform pg_temp.check('mat. access ends on expiry', pg_temp.try(format('select public.material_page(%L, %L, 7)', b, p)) = 'MATERIAL_NOT_FOUND');
  update public.products set status = 'published' where id = p;
  for i in 1..60 loop j := public.material_page(b, p, 1); end loop;
  perform pg_temp.check('mat. speed limit, reported once',
    j->>'limited' = 'true' and (select count(*) from public.audit_log where action = 'material_speed_limit') = 1);
  j := public.admin_copy_lookup(o, lower(public.material_open(b, 't-html')->>'copy_id'));
  perform pg_temp.check('mat. a leaked copy ID names its owner', j->>'email' = 'ben@test.ph'
    and pg_temp.try(format('select public.admin_copy_lookup(%L, ''AP-0000-0000'')', o)) = 'COPY_NOT_FOUND');
  v2 := (public.admin_material_start(o, p, 'm2.html', '', 1)->>'version')::uuid;
  perform public.admin_material_put(v2, '[{"n":1,"title":"N","html":"<p>new</p>","w":900,"h":700}]');
  perform public.admin_material_finish(o, v2);
  perform public.admin_material_set(o, p, 0, v);
  perform pg_temp.check('mat. replace, go back to the old one, switch preview off',
    (select material_version = v and material_pages = 7 from public.products where id = p)
    and jsonb_array_length(public.admin_material_info(p)->'versions') = 2
    and pg_temp.try(format('select public.material_open(%L, ''t-html'')', c)) = 'MATERIAL_NOT_FOUND');
  perform pg_temp.check('mat. clients cannot read pages or call these',
    not has_table_privilege('authenticated', 'public.material_pages', 'select')
    and not has_table_privilege('anon', 'public.material_copies', 'select')
    and not has_function_privilege('authenticated', 'public.material_page(uuid,uuid,integer)', 'execute')
    and not has_function_privilege('anon', 'public.admin_copy_lookup(uuid,text)', 'execute'));
end $$;

-- ---------------------------------------------------------------------------
-- Exam page reads (0033). Cora has no access to t-mock; Ana is given one.
-- ---------------------------------------------------------------------------
do $$
declare
  a uuid := '10000000-0000-0000-0000-000000000001';
  c uuid := '10000000-0000-0000-0000-000000000003';
  z uuid := '30000000-0000-0000-0000-000000000001';
  i jsonb; s jsonb; l jsonb; r jsonb; att uuid;
begin
  update public.attempts set status = 'submitted', submitted_at = now() where user_id in (a, c) and status = 'in_progress';
  update public.enrollments set status = 'ended', ended_at = now() where user_id = a and status = 'active';
  insert into public.enrollments (user_id, product_id, source, access_mode, attempts_allowed)
  values (a, '20000000-0000-0000-0000-000000000001', 'purchase', 'attempts', 2);
  i := public.exam_info(c, z);
  perform pg_temp.check('exam. no access: cannot start', i->>'can_start' = 'false' and i->>'questions' = '2');
  i := public.exam_info(a, z);
  perform pg_temp.check('exam. info: 2 attempts left', i->>'can_start' = 'true' and i->>'attempts_left' = '2');
  s := public.start_attempt(a, z);
  att := (s->>'attempt_id')::uuid;
  l := public.exam_load(a, att);
  perform pg_temp.check('exam. load hides the answers', l->>'status' = 'in_progress'
    and jsonb_array_length(l->'questions') = 2 and l::text not like '%correct%' and l::text not like '%explanation%');
  perform pg_temp.check('exam. others cannot load or review it',
    pg_temp.try(format('select public.exam_load(%L, %L)', c, att)) = 'ATTEMPT_NOT_FOUND'
    and pg_temp.try(format('select public.exam_review(%L, %L)', a, att)) = 'ATTEMPT_OPEN');
  perform public.save_answers(a, att, jsonb_build_array(jsonb_build_object('question_id', '40000000-0000-0000-0000-000000000001', 'choice', 1, 'flagged', true)));
  perform pg_temp.check('exam. saved answer comes back', public.exam_load(a, att)->'answers'->0->>'choice' = '1');
  perform public.submit_attempt(att, a, false);
  r := public.exam_review(a, att);
  perform pg_temp.check('exam. review: answered item shows key, unanswered does not',
    r->>'score' = '1' and r->'items'->0->>'correct' = 'true' and r->'items'->0->>'correct_index' = '1'
    and r->'items'->1->'correct_index' = 'null'::jsonb and r->'items'->1->'explanation' = 'null'::jsonb);
  i := public.exam_info(a, z);
  perform pg_temp.check('exam. info after: 1 left, past result listed', i->>'attempts_left' = '1' and jsonb_array_length(i->'past') >= 1);
  perform pg_temp.check('exam. clients cannot call these',
    not has_function_privilege('authenticated', 'public.exam_review(uuid,uuid)', 'execute')
    and not has_function_privilege('anon', 'public.exam_info(uuid,uuid)', 'execute'));
end $$;

-- ---------------------------------------------------------------------------
-- Security spot checks
-- ---------------------------------------------------------------------------
select pg_temp.check('sec. leaderboard callable by anon, shows display names only',
  has_function_privilege('anon', 'public.leaderboard(uuid,integer)', 'execute')
  and not has_function_privilege('anon', 'public.create_order(uuid,uuid,text,text,text,boolean)', 'execute')
  and not has_function_privilege('authenticated', 'public.fulfil_order(uuid,uuid,text)', 'execute'));
select pg_temp.check('sec. coupons and questions unreadable by clients',
  not has_table_privilege('anon', 'public.coupons', 'select')
  and not has_table_privilege('authenticated', 'public.questions', 'select'));
select pg_temp.check('sec. audit_log is append-only even for the owner',
  pg_temp.try('delete from public.audit_log') = 'audit_log is append-only');

-- ---------------------------------------------------------------------------
-- Subject C and topics (0027)
-- ---------------------------------------------------------------------------
do $$
declare v_a uuid; v_r jsonb;
begin
  insert into public.products (id, slug, type, subject, title, price_php, status, access_mode) values
    ('20000000-0000-0000-0000-000000000021', 't-free-c', 'free', 'C', 'Subject C Sampler', 0, 'published', 'unlimited');
  insert into public.quizzes (id, slug, title, subject, time_limit_sec, status) values
    ('30000000-0000-0000-0000-000000000021', 't-quiz-c', 'Subject C Sampler', 'C', 600, 'published');
  insert into public.pack_quizzes (product_id, quiz_id) values
    ('20000000-0000-0000-0000-000000000021', '30000000-0000-0000-0000-000000000021');
  insert into public.questions (id, quiz_id, question_number, question_text, options, correct_index, subject, topic_code) values
    ('40000000-0000-0000-0000-000000000021', '30000000-0000-0000-0000-000000000021', 1, 'Q1', '["a","b"]', 0, 'C', 'C-BLD-01'),
    ('40000000-0000-0000-0000-000000000022', '30000000-0000-0000-0000-000000000021', 2, 'Q2', '["a","b"]', 0, null, null);

  perform pg_temp.check('topics. 54 codes: A 24, B 17, C 13',
    (select count(*) filter (where subject = 'A') = 24 and count(*) filter (where subject = 'B') = 17
        and count(*) filter (where subject = 'C') = 13 from public.topics));
  perform pg_temp.check('topics. unknown code refused',
    pg_temp.try($q$update public.questions set topic_code = 'C-BLD-99' where id = '40000000-0000-0000-0000-000000000021'$q$) like '%questions_topic_code_fkey%');
  perform pg_temp.check('topics. code from another subject refused',
    pg_temp.try($q$update public.questions set topic_code = 'A-HIS-01' where id = '40000000-0000-0000-0000-000000000021'$q$) like '%questions_topic_code_fkey%');
  perform pg_temp.check('topics. code without a subject refused',
    pg_temp.try($q$update public.questions set topic_code = 'C-BLD-01' where id = '40000000-0000-0000-0000-000000000022'$q$) like '%questions_topic_needs_subject_check%');
  perform pg_temp.check('topics. clients read but cannot write',
    has_table_privilege('anon', 'public.topics', 'select')
    and not has_table_privilege('authenticated', 'public.topics', 'insert')
    and not has_table_privilege('authenticated', 'public.topics', 'update'));

  -- Ben may have an attempt open from an earlier check; close it first.
  perform public.submit_attempt(id, user_id) from public.attempts
    where user_id = '10000000-0000-0000-0000-000000000002' and status = 'in_progress';
  v_a := (public.start_attempt('10000000-0000-0000-0000-000000000002',
            '30000000-0000-0000-0000-000000000021')->>'attempt_id')::uuid;
  perform public.save_answers('10000000-0000-0000-0000-000000000002', v_a,
    '[{"question_id":"40000000-0000-0000-0000-000000000021","choice":0}]');
  v_r := public.submit_attempt(v_a, '10000000-0000-0000-0000-000000000002');
  perform pg_temp.check('subject C. scored as C, incl. fallback to the quiz subject',
    v_r->'breakdown' = '{"C":{"correct":1,"total":2}}'::jsonb, v_r::text);
end $$;

-- ---------------------------------------------------------------------------
-- PayMongo webhook claim (0035) and the full checkout flow it drives
-- ---------------------------------------------------------------------------
do $$
declare
  v_p   uuid;
  v_o   jsonb;
  v_id  uuid;
  c     jsonb;
  r     jsonb;
begin
  insert into public.products (slug, type, subject, title, price_php, status, access_mode, attempts_per_purchase)
  values ('t-paymongo', 'quiz', 'A', 'PayMongo Pack', 49, 'published', 'attempts', 2) returning id into v_p;

  -- create-payment: order, then the checkout session id is attached
  v_o := public.create_order('10000000-0000-0000-0000-000000000003', v_p, 'maya', null, null, true);
  v_id := (v_o->>'order_id')::uuid;
  perform pg_temp.check('pm. a maya order starts as created at the full price',
    v_o->>'status' = 'created' and (v_o->>'total_php')::int = 49, v_o::text);
  perform pg_temp.check('pm. attach_checkout accepts a created order',
    public.attach_checkout(v_id, 'cs_pm_1', 'https://checkout.paymongo.com/x'));
  perform pg_temp.check('pm. attach_checkout -> awaiting_payment',
    (select status = 'awaiting_payment' and provider_ref = 'cs_pm_1' from public.orders where id = v_id));

  -- the webhook finds the order by session id, even with junk metadata
  c := public.claim_payment_event('evt_pm_1', 'checkout_session.payment.paid', '{"a":1}', 'cs_pm_1', null);
  perform pg_temp.check('pm. first delivery is claimed, order found by session id',
    (c->>'claim')::boolean and (c->>'order_id')::uuid = v_id, c::text);
  -- the first delivery died before finishing: the retry must get through
  c := public.claim_payment_event('evt_pm_1', 'checkout_session.payment.paid', '{"a":1}', 'cs_pm_1', null);
  perform pg_temp.check('pm. an unfinished event is claimed again on retry', (c->>'claim')::boolean, c::text);

  r := public.apply_payment_paid((c->>'order_id')::uuid, 49, 'PHP', 'pay_pm_1', '{}');
  perform public.finish_payment_event('evt_pm_1', r->>'outcome');
  perform pg_temp.check('pm. paid event fulfils the order',
    r->>'outcome' = 'fulfilled'
    and (select status = 'paid' and provider_payment_id = 'pay_pm_1' from public.orders where id = v_id), r::text);
  perform pg_temp.check('pm. the buyer is enrolled once, with the pack''s attempts',
    (select count(*) = 1 and min(attempts_allowed) = 2 from public.enrollments
      where order_id = v_id and status = 'active'));

  c := public.claim_payment_event('evt_pm_1', 'checkout_session.payment.paid', '{"a":1}', 'cs_pm_1', null);
  perform pg_temp.check('pm. a finished event is not claimed again', not (c->>'claim')::boolean, c::text);
  perform pg_temp.check('pm. the event is stored once with its outcome',
    (select count(*) = 1 and min(outcome) = 'fulfilled' from public.payment_events where provider_event_id = 'evt_pm_1'));

  -- buying it again while owned is refused before PayMongo is called
  perform pg_temp.check('pm. a second purchase while owned -> ALREADY_OWNED',
    pg_temp.try(format('select public.create_order(%L, %L, ''gcash'', null, null, true)',
      '10000000-0000-0000-0000-000000000003', v_p)) = 'ALREADY_OWNED');

  -- unknown session and order: stored without an order, never a crash
  c := public.claim_payment_event('evt_pm_2', 'checkout_session.payment.paid', '{}', 'cs_nobody', gen_random_uuid());
  perform pg_temp.check('pm. unknown session/order is claimed with no order',
    (c->>'claim')::boolean and c->>'order_id' is null, c::text);
  r := public.apply_payment_paid(null, 49, 'PHP', 'pay_pm_2', '{}');
  perform pg_temp.check('pm. paying an unknown order opens an incident', r->>'outcome' = 'unmatched', r::text);

  -- metadata order id is the fallback when the session id is missing
  v_o := public.create_order('10000000-0000-0000-0000-000000000002', v_p, 'qrph', null, null, true);
  c := public.claim_payment_event('evt_pm_3', 'checkout_session.payment.paid', '{}', null, (v_o->>'order_id')::uuid);
  perform pg_temp.check('pm. order found from metadata when no session id',
    (c->>'order_id')::uuid = (v_o->>'order_id')::uuid, c::text);
  r := public.apply_payment_paid((c->>'order_id')::uuid, 4.90, 'PHP', 'pay_pm_3', '{}');
  perform pg_temp.check('pm. a short payment is held, not fulfilled',
    r->>'outcome' = 'amount_mismatch'
    and (select status = 'on_hold' from public.orders where id = (v_o->>'order_id')::uuid), r::text);

  perform pg_temp.check('pm. an empty event id is refused',
    pg_temp.try('select public.claim_payment_event('''', ''x'', ''{}'', null, null)') = 'EVENT_ID_REQUIRED');
end $$;

-- ---------------------------------------------------------------------------
-- Opening online payment (0035): payments_open + payment_gate
-- ---------------------------------------------------------------------------
do $$
declare
  o uuid := '10000000-0000-0000-0000-000000000009';  -- head admin
  s uuid := '10000000-0000-0000-0000-000000000003';  -- student
  g text := 'select public.payment_gate(%L, %L)';
begin
  perform pg_temp.check('gate. payments_open is seeded closed and display-safe',
    (select value = 'false' and display_safe from public.settings where key = 'payments_open'));
  perform pg_temp.check('gate. closed: a student is refused, the head admin may test',
    pg_temp.try(format(g, s, false)) = 'PAYMENTS_CLOSED' and pg_temp.try(format(g, o, false)) = 'OK');
  perform pg_temp.check('gate. a test key keeps students out, admins in',
    pg_temp.try(format(g, s, true)) = 'PAYMENTS_TEST_ONLY' and pg_temp.try(format(g, o, true)) = 'OK');

  perform public.admin_team_prepare(o, 'ben@test.ph', true);
  perform public.admin_team_activate(o, 'ben@test.ph');
  perform pg_temp.check('gate. only the head admin may open payment',
    pg_temp.try(format('select public.admin_site_setting(%L, ''payments_open'', ''true'')', '10000000-0000-0000-0000-000000000002')) = 'OWNER_ONLY');
  perform public.admin_team_remove(o, 'ben@test.ph');
  perform pg_temp.check('gate. payments_open takes only true or false',
    pg_temp.try(format('select public.admin_site_setting(%L, ''payments_open'', ''yes'')', o)) = 'SETTING_INVALID');

  perform public.admin_site_setting(o, 'payments_open', 'true');
  perform pg_temp.check('gate. opened: a student may pay with a live key, still not with a test key',
    pg_temp.try(format(g, s, false)) = 'OK' and pg_temp.try(format(g, s, true)) = 'PAYMENTS_TEST_ONLY');
  perform pg_temp.check('gate. opening payment is audited',
    exists (select 1 from public.audit_log where area = 'settings' and action = 'setting_changed'
            and target = 'payments_open'));
  perform public.admin_site_setting(o, 'payments_open', 'false');
  perform pg_temp.check('gate. the other site settings still save',
    pg_temp.try(format('select public.admin_site_setting(%L, ''announcement_banner'', ''Hi'')', o)) = 'OK');
  perform pg_temp.check('gate. clients cannot call the gate',
    not has_function_privilege('authenticated', 'public.payment_gate(uuid,boolean)', 'execute')
    and not has_function_privilege('anon', 'public.payment_gate(uuid,boolean)', 'execute'));
end $$;

-- ---------------------------------------------------------------------------
select n, case when ok then 'PASS' else 'FAIL' end as result, name, detail from t_results order by n;
do $$
declare v_fail int;
begin
  select count(*) into v_fail from t_results where not ok;
  if v_fail > 0 then
    raise exception '% acceptance check(s) failed', v_fail;
  end if;
  raise warning 'ALL % ACCEPTANCE CHECKS PASSED', (select count(*) from t_results);
end $$;
