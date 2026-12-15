-- CT and progress boundaries without clock overrides: IST date boundary of accepted_at, rotation continuity
-- across month, year, leap day and before day zero, next reset instant, yesterday-active and missed streaks,
-- level thresholds, rollback leaving nothing, and historical replay (RW11).
-- Lock-before-clock ordering and midnight waits need overlapping sessions: tests/integration/concurrency.test.ts.
begin;
create extension if not exists pgtap with schema extensions;
select plan(24);

insert into auth.users (id, aud, role, is_anonymous)
select ('40000000-0000-4000-8000-0000000000' || lpad(g::text, 2, '0'))::uuid, 'authenticated', 'authenticated', true
  from generate_series(1, 11) g;

create temporary table t_ctx as select (clock_timestamp() at time zone 'Asia/Kolkata')::date as today;
create temporary table t_result (label text primary key, j jsonb not null);
grant select on t_ctx to service_role;
grant select, insert on t_result to service_role;

prepare hist(uuid, date, smallint, timestamptz) as
  insert into vr_private.submissions (user_id, challenge_date, challenge_id, request_id, language_code, xp_amount,
    duration_ms, mime_type, byte_count, audio_data, consent_version, accepted_at)
  values ($1, $2, $3, gen_random_uuid(), 'en', 100, 15000, 'audio/webm', 4, '\x01020304'::bytea, '2026-12-15', $4);

-- Rotation continuity. Expected IDs were computed independently: (days since 2026-01-01) mod 14, plus 1.
select lives_ok($$execute hist('40000000-0000-4000-8000-000000000001', '2025-12-31', 14, '2025-12-31 12:00+05:30')$$, 'before day zero wraps to 14');
select lives_ok($$execute hist('40000000-0000-4000-8000-000000000001', '2026-01-01', 1, '2026-01-01 12:00+05:30')$$, 'day zero is challenge 1');
select lives_ok($$execute hist('40000000-0000-4000-8000-000000000001', '2026-12-31', 1, '2026-12-31 12:00+05:30')$$, 'year end');
select lives_ok($$execute hist('40000000-0000-4000-8000-000000000001', '2027-01-01', 2, '2027-01-01 12:00+05:30')$$, 'new year continues the cycle');
select lives_ok($$execute hist('40000000-0000-4000-8000-000000000001', '2028-02-28', 5, '2028-02-28 12:00+05:30')$$, 'before leap day');
select lives_ok($$execute hist('40000000-0000-4000-8000-000000000001', '2028-02-29', 6, '2028-02-29 12:00+05:30')$$, 'leap day');
select lives_ok($$execute hist('40000000-0000-4000-8000-000000000001', '2028-03-01', 7, '2028-03-01 12:00+05:30')$$, 'after leap day');
select throws_ok($$execute hist('40000000-0000-4000-8000-000000000001', '2028-03-02', 9, '2028-03-02 12:00+05:30')$$,
  '23514', null, 'a challenge that does not match the rotation is rejected');

-- The challenge date is the IST date of acceptance, exactly at midnight IST (18:30 UTC).
select lives_ok($$execute hist('40000000-0000-4000-8000-000000000001', '2026-06-10', 7, '2026-06-10 18:29:59.999999+00')$$,
  'last microsecond before midnight IST belongs to the earlier date');
select throws_ok($$execute hist('40000000-0000-4000-8000-000000000001', '2026-06-10', 7, '2026-06-10 18:30:00+00')$$,
  '23514', null, 'midnight IST belongs to the next date');

-- Progress fixtures. u2: yesterday and the day before. u3: three and two days ago (missed yesterday).
-- u4-u9: 2, 3, 7, 15, 29 and 30 rewarded days ending yesterday.
insert into vr_private.submissions (user_id, challenge_date, challenge_id, request_id, language_code, xp_amount,
  duration_ms, mime_type, byte_count, audio_data, consent_version, accepted_at)
select u, d, (((d - date '2026-01-01') % 14 + 14) % 14 + 1)::smallint, gen_random_uuid(), 'en', 100, 15000,
       'audio/webm', 4, '\x01020304'::bytea, '2026-12-15', (d + time '12:00') at time zone 'Asia/Kolkata'
  from t_ctx,
       lateral (values ('40000000-0000-4000-8000-000000000002'::uuid, 1, 2), ('40000000-0000-4000-8000-000000000003', 2, 3),
                       ('40000000-0000-4000-8000-000000000004', 1, 2), ('40000000-0000-4000-8000-000000000005', 1, 3),
                       ('40000000-0000-4000-8000-000000000006', 1, 7), ('40000000-0000-4000-8000-000000000007', 1, 15),
                       ('40000000-0000-4000-8000-000000000008', 1, 29), ('40000000-0000-4000-8000-000000000009', 1, 30)) f(u, first_back, last_back),
       lateral (select today - g as d from generate_series(first_back, last_back) g) days;

-- Historical row for replay: three days ago with a known request and bytes.
insert into vr_private.submissions (user_id, challenge_date, challenge_id, request_id, language_code, xp_amount,
  duration_ms, mime_type, byte_count, audio_data, consent_version, accepted_at)
select '40000000-0000-4000-8000-000000000011', today - 3, ((((today - 3) - date '2026-01-01') % 14 + 14) % 14 + 1)::smallint,
       'b0000000-0000-4000-8000-000000000011', 'en', 100, 15000, 'audio/webm', 4, '\x01020304'::bytea, '2026-12-15',
       ((today - 3) + time '09:15') at time zone 'Asia/Kolkata'
  from t_ctx;

set local role service_role;
insert into t_result
select l, j from t_ctx, lateral (values
  ('u2', vr_api.get_dashboard('40000000-0000-4000-8000-000000000002', null, null)),
  ('u3', vr_api.get_dashboard('40000000-0000-4000-8000-000000000003', null, null)),
  ('u4', vr_api.get_dashboard('40000000-0000-4000-8000-000000000004', null, null)),
  ('u5', vr_api.get_dashboard('40000000-0000-4000-8000-000000000005', null, null)),
  ('u6', vr_api.get_dashboard('40000000-0000-4000-8000-000000000006', null, null)),
  ('u7', vr_api.get_dashboard('40000000-0000-4000-8000-000000000007', null, null)),
  ('u8', vr_api.get_dashboard('40000000-0000-4000-8000-000000000008', null, null)),
  ('u9', vr_api.get_dashboard('40000000-0000-4000-8000-000000000009', null, null)),
  ('replay_hist', vr_api.accept_submission('40000000-0000-4000-8000-000000000011', 'b0000000-0000-4000-8000-000000000011',
     today - 3, ((((today - 3) - date '2026-01-01') % 14 + 14) % 14 + 1)::smallint, 'en', '2026-12-15', 15000, 'AQIDBA==')),
  ('replay_hist_changed', vr_api.accept_submission('40000000-0000-4000-8000-000000000011', 'b0000000-0000-4000-8000-000000000011',
     today - 3, ((((today - 3) - date '2026-01-01') % 14 + 14) % 14 + 1)::smallint, 'en', '2026-12-15', 16000, 'AQIDBA==')),
  ('new_request_past_date', vr_api.accept_submission('40000000-0000-4000-8000-000000000011', gen_random_uuid(),
     today - 3, ((((today - 3) - date '2026-01-01') % 14 + 14) % 14 + 1)::smallint, 'en', '2026-12-15', 15000, 'AQIDBA=='))
) v(l, j);
insert into t_result
select 'u2_today', vr_api.accept_submission('40000000-0000-4000-8000-000000000002', gen_random_uuid(), today,
         (((today - date '2026-01-01') % 14 + 14) % 14 + 1)::smallint, 'en', '2026-12-15', 12000, 'AQIDBA==')
  from t_ctx;
insert into t_result
select 'u2_after', vr_api.get_dashboard('40000000-0000-4000-8000-000000000002', null, null);

-- Rollback leaves neither the row nor its reward.
savepoint before_accept;
select vr_api.accept_submission('40000000-0000-4000-8000-000000000010', 'c0000000-0000-4000-8000-000000000010', today,
         (((today - date '2026-01-01') % 14 + 14) % 14 + 1)::smallint, 'en', '2026-12-15', 12000, 'AQIDBA==') from t_ctx;
rollback to savepoint before_accept;
reset role;

select is((select count(*)::int from vr_private.submissions where user_id = '40000000-0000-4000-8000-000000000010'), 0,
  'a rolled-back acceptance persists nothing');
set local role service_role;
insert into t_result
select 'after_rollback', vr_api.accept_submission('40000000-0000-4000-8000-000000000010', 'c0000000-0000-4000-8000-000000000010', today,
         (((today - date '2026-01-01') % 14 + 14) % 14 + 1)::smallint, 'en', '2026-12-15', 12000, 'AQIDBA==') from t_ctx;
reset role;
select is((select j->>'outcome' from t_result where label = 'after_rollback'), 'accepted', 'the same request later commits fresh, not as a replay');

-- Next reset instant.
select is((select (j->>'nextResetAt')::timestamptz from t_result where label = 'u2'),
          (select ((today + 1)::timestamp at time zone 'Asia/Kolkata') from t_ctx), 'next reset is the next IST midnight');
select is((select to_char((j->>'nextResetAt')::timestamptz at time zone 'UTC', 'HH24:MI') from t_result where label = 'u2'),
          '18:30', 'IST midnight is 18:30 UTC');

-- Streaks, activity and history.
select is((select array[j->>'currentStreak', j->>'bestStreak'] from t_result where label = 'u2'), array['2', '2'],
  'yesterday-active streak counts before today is completed');
select is((select array[j->>'currentStreak', j->>'bestStreak'] from t_result where label = 'u3'), array['0', '2'],
  'a missed yesterday resets the current streak and keeps the best');
select is((select array_agg((a->>'completed')::boolean order by a->>'date') from t_result, jsonb_array_elements(j->'activity') a where label = 'u2'),
          array[false, false, false, false, true, true, false], 'seven-day activity marks rewarded days and open today');
select is((select array[jsonb_array_length(j->'recentRewards')::text, j->'recentRewards'->0->>'challengeDate']
             from t_result where label = 'u2'),
          (select array['2', (today - 1)::text] from t_ctx), 'recent rewards are newest first');
select is((select array[j->>'totalXp', j->>'currentStreak', j->>'bestStreak', j->>'level'] from t_result where label = 'u2_after'),
          array['300', '3', '3', '2'], 'completing today extends the streak and reaches level 2');

-- Level thresholds 0/300/700/1500/3000.
select is((select array_agg(j->>'level' order by label) from t_result where label in ('u4', 'u5', 'u6', 'u7', 'u8', 'u9')),
          array['1', '2', '3', '4', '4', '5'], '200, 300, 700, 1500, 2900 and 3000 XP map to levels 1, 2, 3, 4, 4, 5');

-- Historical replay preserves the original receipt; changed metadata conflicts; a new request learns the winner.
select is((select array[j->>'outcome', j->'receipt'->>'challengeDate', j->'receipt'->>'durationMs'] from t_result where label = 'replay_hist'),
          (select array['replayed', (today - 3)::text, '15000'] from t_ctx), 'historical replay returns the original receipt');
select is((select (j->'receipt'->>'acceptedAt')::timestamptz from t_result where label = 'replay_hist'),
          (select ((today - 3) + time '09:15') at time zone 'Asia/Kolkata' from t_ctx), 'original acceptance time is preserved');
select is((select j->>'outcome' from t_result where label = 'replay_hist_changed'), 'request_conflict', 'changed duration conflicts');
select is((select array[j->>'outcome', j->>'requestMatch'] from t_result where label = 'new_request_past_date'),
          array['already_completed', 'false'], 'a new request for a completed past date returns that winner');

select * from finish();
rollback;
