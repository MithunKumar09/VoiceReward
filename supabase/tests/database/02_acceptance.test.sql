-- RW01-RW06 (single-transaction scope), CT reconciliation basics, progress derivation and intake switch.
-- Every RPC call runs as service_role. Results are stored in a temporary table and asserted as postgres.
-- Concurrency, midnight ordering, capacity races and suspension races are Phase 2 tests.
begin;
create extension if not exists pgtap with schema extensions;
select plan(48);

insert into auth.users (id, aud, role, is_anonymous) values
  ('10000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', true),
  ('10000000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', true),
  ('10000000-0000-4000-8000-000000000003', 'authenticated', 'authenticated', true);

create temporary table t_ctx as
select d as today, (((d - date '2026-01-01') % 14 + 14) % 14 + 1)::smallint as challenge,
       pg_catalog.encode(pg_catalog.convert_to(repeat('A', 3000), 'UTF8'), 'base64') as audio_a,
       pg_catalog.encode(pg_catalog.convert_to(repeat('B', 3000), 'UTF8'), 'base64') as audio_b
  from (select (clock_timestamp() at time zone 'Asia/Kolkata')::date as d) x;
create temporary table t_result (label text primary key, j jsonb not null);
grant select on t_ctx to service_role;
grant select, insert on t_result to service_role;

-- Historical rewards for user 2: two runs of two days ending yesterday.
insert into vr_private.submissions (user_id, challenge_date, challenge_id, request_id, language_code, xp_amount,
  duration_ms, mime_type, byte_count, audio_data, consent_version, accepted_at)
select '10000000-0000-4000-8000-000000000002', d, (((d - date '2026-01-01') % 14 + 14) % 14 + 1)::smallint,
       gen_random_uuid(), 'en', 100, 15000, 'audio/webm', 4, '\x01020304'::bytea, '2026-12-15',
       (d + time '12:00') at time zone 'Asia/Kolkata'
  from t_ctx, unnest(array[today - 5, today - 4, today - 2, today - 1]) d;

set local role service_role;
insert into t_result
select l, j from t_ctx, lateral (values
  ('first', vr_api.accept_submission('10000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001',
     today, challenge, 'en', '2026-12-15', 12000, audio_a)),
  ('replay', vr_api.accept_submission('10000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001',
     today, challenge, 'en', '2026-12-15', 12000, audio_a)),
  ('conflict_bytes', vr_api.accept_submission('10000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001',
     today, challenge, 'en', '2026-12-15', 12000, audio_b)),
  ('conflict_language', vr_api.accept_submission('10000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001',
     today, challenge, 'kn', '2026-12-15', 12000, audio_a)),
  ('conflict_duration', vr_api.accept_submission('10000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001',
     today, challenge, 'en', '2026-12-15', 12001, audio_a)),
  ('second_request', vr_api.accept_submission('10000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000002',
     today, challenge, 'en', '2026-12-15', 20000, audio_b)),
  ('expired', vr_api.accept_submission('10000000-0000-4000-8000-000000000003', 'a0000000-0000-4000-8000-000000000003',
     today - 1, challenge, 'en', '2026-12-15', 12000, audio_a)),
  ('future', vr_api.accept_submission('10000000-0000-4000-8000-000000000003', 'a0000000-0000-4000-8000-000000000003',
     today + 1, challenge, 'en', '2026-12-15', 12000, audio_a)),
  ('wrong_challenge', vr_api.accept_submission('10000000-0000-4000-8000-000000000003', 'a0000000-0000-4000-8000-000000000003',
     today, (challenge % 14 + 1)::smallint, 'en', '2026-12-15', 12000, audio_a)),
  ('stale_consent', vr_api.accept_submission('10000000-0000-4000-8000-000000000003', 'a0000000-0000-4000-8000-000000000003',
     today, challenge, 'en', '2026-01-01', 12000, audio_a)),
  ('short', vr_api.accept_submission('10000000-0000-4000-8000-000000000003', 'a0000000-0000-4000-8000-000000000003',
     today, challenge, 'en', '2026-12-15', 9499, audio_a)),
  ('empty', vr_api.accept_submission('10000000-0000-4000-8000-000000000003', 'a0000000-0000-4000-8000-000000000003',
     today, challenge, 'en', '2026-12-15', 12000, '')),
  ('oversize', vr_api.accept_submission('10000000-0000-4000-8000-000000000003', 'a0000000-0000-4000-8000-000000000003',
     today, challenge, 'en', '2026-12-15', 12000, repeat('A', 699053)))
) as calls(l, j);
reset role;
create temporary table t_first_row as
select s.xp_amount, s.byte_count, octet_length(s.audio_data) as stored_bytes,
       s.audio_data = convert_to(repeat('A', 3000), 'UTF8') as same_bytes
  from vr_private.submissions s where s.user_id = '10000000-0000-4000-8000-000000000001';
set local role service_role;
insert into t_result
select 'dash_u1', vr_api.get_dashboard('10000000-0000-4000-8000-000000000001', null, null);
insert into t_result
select l, j from t_ctx, lateral (values
  ('lookup_match', vr_api.get_dashboard('10000000-0000-4000-8000-000000000001', today, 'a0000000-0000-4000-8000-000000000001')),
  ('lookup_other', vr_api.get_dashboard('10000000-0000-4000-8000-000000000001', today, 'a0000000-0000-4000-8000-000000000009')),
  ('lookup_wrong_date', vr_api.get_dashboard('10000000-0000-4000-8000-000000000001', today - 1, 'a0000000-0000-4000-8000-000000000001')),
  ('lookup_open', vr_api.get_dashboard('10000000-0000-4000-8000-000000000003', today, null)),
  ('lookup_expired', vr_api.get_dashboard('10000000-0000-4000-8000-000000000003', today - 3, null)),
  ('lookup_future', vr_api.get_dashboard('10000000-0000-4000-8000-000000000003', today + 1, null)),
  ('dash_u2_before', vr_api.get_dashboard('10000000-0000-4000-8000-000000000002', null, null))
) as calls(l, j);
insert into t_result
select 'u2_today', vr_api.accept_submission('10000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000022',
  today, challenge, 'kn', '2026-12-15', 30500, audio_b) from t_ctx;
insert into t_result
select 'dash_u2_after', vr_api.get_dashboard('10000000-0000-4000-8000-000000000002', null, null);
insert into t_result
select 'delete_other', vr_api.delete_submission_audio('10000000-0000-4000-8000-000000000003',
  (select (j #>> '{receipt,submissionId}')::uuid from t_result where label = 'first'));
insert into t_result
select 'delete', vr_api.delete_submission_audio('10000000-0000-4000-8000-000000000001',
  (select (j #>> '{receipt,submissionId}')::uuid from t_result where label = 'first'));
insert into t_result
select 'delete_again', vr_api.delete_submission_audio('10000000-0000-4000-8000-000000000001',
  (select (j #>> '{receipt,submissionId}')::uuid from t_result where label = 'first'));
insert into t_result
select l, j from t_ctx, lateral (values
  ('replay_deleted', vr_api.accept_submission('10000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001',
     today, challenge, 'en', '2026-12-15', 12000, audio_b)),
  ('replay_deleted_conflict', vr_api.accept_submission('10000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001',
     today, challenge, 'en', '2026-12-15', 15000, audio_a)),
  ('dash_u1_deleted', vr_api.get_dashboard('10000000-0000-4000-8000-000000000001', null, null))
) as calls(l, j);
reset role;

-- Intake switch: with effective INSERT revoked, a new eligible request is refused before any write.
revoke insert on vr_private.submissions from service_role;
set local role service_role;
insert into t_result
select 'disabled', vr_api.accept_submission('10000000-0000-4000-8000-000000000003', 'a0000000-0000-4000-8000-000000000003',
  today, challenge, 'en', '2026-12-15', 12000, audio_a) from t_ctx;
insert into t_result
select 'dash_disabled', vr_api.get_dashboard('10000000-0000-4000-8000-000000000003', null, null);
insert into t_result
select 'replay_while_disabled', vr_api.accept_submission('10000000-0000-4000-8000-000000000002',
  'a0000000-0000-4000-8000-000000000022', today, challenge, 'kn', '2026-12-15', 30500, audio_b) from t_ctx;
reset role;
grant insert on vr_private.submissions to service_role;

create temporary view r as select label, j from t_result;

-- RW01: first valid recording stores real bytes and exactly 100 XP.
select is((select j->>'outcome' from r where label = 'first'), 'accepted', 'first request accepted');
select is((select (j #>> '{receipt,xpAmount}')::integer from r where label = 'first'), 100, 'receipt carries 100 XP');
select is((select array_agg(array[xp_amount::text, byte_count::text, stored_bytes::text, same_bytes::text]) from t_first_row),
          array[array['100', '3000', '3000', 'true']], 'one row with the exact submitted bytes and 100 XP');
select is((select count(*)::integer from vr_private.submissions
            where user_id = '10000000-0000-4000-8000-000000000001'), 1, 'user 1 has exactly one reward row');
-- RW02: identical replay returns the original receipt.
select is((select j->>'outcome' from r where label = 'replay'), 'replayed', 'identical replay');
select is((select j->'receipt' from r where label = 'replay'), (select j->'receipt' from r where label = 'first'),
          'replay receipt identical to original');
-- RW03-RW05: same request with different bytes, language or duration conflicts.
select is((select j->>'outcome' from r where label = 'conflict_bytes'), 'request_conflict', 'different bytes conflict');
select is((select j->>'outcome' from r where label = 'conflict_language'), 'request_conflict', 'different language conflicts');
select is((select j->>'outcome' from r where label = 'conflict_duration'), 'request_conflict', 'different duration conflicts');
-- RW06: different request on a completed date returns the winner.
select is((select j->>'outcome' from r where label = 'second_request'), 'already_completed', 'second request loses');
select is((select j #>> '{receipt,submissionId}' from r where label = 'second_request'),
          (select j #>> '{receipt,submissionId}' from r where label = 'first'), 'winning receipt returned');
select is((select (j->>'requestMatch')::boolean from r where label = 'second_request'), false, 'winner is another request');
-- Eligibility and validation outcomes. None write.
select is((select j->>'outcome' from r where label = 'expired'), 'challenge_expired', 'closed date expired');
select is((select j->>'outcome' from r where label = 'future'), 'challenge_mismatch', 'future date mismatch');
select is((select j->>'outcome' from r where label = 'wrong_challenge'), 'challenge_mismatch', 'wrong challenge mismatch');
select is((select j->>'outcome' from r where label = 'stale_consent'), 'consent_required', 'stale consent refused');
select is((select j->>'outcome' from r where label = 'short'), 'invalid_audio', 'duration below floor refused');
select is((select j->>'outcome' from r where label = 'empty'), 'invalid_audio', 'empty audio refused');
select is((select j->>'outcome' from r where label = 'oversize'), 'invalid_audio', 'encoded length refused before decode');
select is((select count(*)::integer from vr_private.submissions where user_id = '10000000-0000-4000-8000-000000000003'),
          0, 'refused requests wrote nothing');
-- Dashboard for a first reward.
select is((select j->>'totalXp' from r where label = 'dash_u1'), '100', 'total XP 100');
select is((select j->>'currentStreak' from r where label = 'dash_u1'), '1', 'current streak 1');
select is((select j->>'level' from r where label = 'dash_u1'), '1', 'level 1');
select is((select j #>> '{todayReceipt,submissionId}' from r where label = 'dash_u1'),
          (select j #>> '{receipt,submissionId}' from r where label = 'first'), 'today receipt present');
select is((select jsonb_array_length(j->'activity') from r where label = 'dash_u1'), 7, 'seven activity days');
select is((select j #>> '{activity,6,completed}' from r where label = 'dash_u1'), 'true', 'today marked complete');
select is((select j->>'intakeOpen' from r where label = 'dash_u1'), 'true', 'intake open');
select is((select j->'audio_data' from r where label = 'dash_u1'), null, 'dashboard carries no audio');
-- Refresh recovery: status lookup by request and date.
select is((select j #>> '{lookup,status}' from r where label = 'lookup_match'), 'completed', 'lookup completed');
select is((select j #>> '{lookup,requestMatch}' from r where label = 'lookup_match'), 'true', 'lookup matches request');
select is((select j #>> '{lookup,requestMatch}' from r where label = 'lookup_other'), 'false', 'unknown request sees winner');
select is((select j #>> '{lookup,status}' from r where label = 'lookup_wrong_date'), 'request_conflict', 'request on other date');
select is((select j #>> '{lookup,status}' from r where label = 'lookup_open'), 'open', 'today without receipt is open');
select is((select j #>> '{lookup,status}' from r where label = 'lookup_expired'), 'expired', 'closed date without receipt expired');
select is((select j #>> '{lookup,status}' from r where label = 'lookup_future'), 'future', 'future date flagged');
-- Streaks and levels derived from full history.
select is((select array[j->>'totalXp', j->>'currentStreak', j->>'bestStreak', j->>'level'] from r where label = 'dash_u2_before'),
          array['400', '2', '2', '2'], 'history: 400 XP, streak 2 ending yesterday, best 2, level 2');
select is((select j->>'outcome' from r where label = 'u2_today'), 'accepted', 'Kannada response at 30,500 ms accepted');
select is((select array[j->>'totalXp', j->>'currentStreak', j->>'bestStreak'] from r where label = 'dash_u2_after'),
          array['500', '3', '3'], 'today extends the run to 3');
-- Audio deletion keeps XP, is ownership scoped and idempotent. Replay never restores bytes.
select is((select j->>'outcome' from r where label = 'delete_other'), 'not_found', 'other account cannot delete');
select is((select j->>'outcome' from r where label = 'delete'), 'deleted', 'owner deletes audio');
select is((select j->>'outcome' from r where label = 'delete_again'), 'already_deleted', 'repeat deletion succeeds');
select is((select j->>'outcome' from r where label = 'replay_deleted'), 'replayed', 'replay after deletion compares metadata');
select is((select j #>> '{receipt,audioDeleted}' from r where label = 'replay_deleted'), 'true', 'replay reports deleted audio');
select is((select j->>'outcome' from r where label = 'replay_deleted_conflict'), 'request_conflict', 'metadata change conflicts');
select is((select array[j->>'totalXp', jsonb_array_length(j->'retainedRecordings')::text] from r where label = 'dash_u1_deleted'),
          array['100', '0'], 'XP survives deletion, no retained recording listed');
-- Intake switch.
select is((select j->>'outcome' from r where label = 'disabled'), 'intake_disabled', 'revoked insert refuses new intake');
select is((select array[j->>'intakeOpen', j->>'intakeReason'] from r where label = 'dash_disabled'),
          array['false', 'intake_disabled'], 'dashboard reports suspension');
select is((select j->>'outcome' from r where label = 'replay_while_disabled'), 'replayed', 'replay still works while suspended');

select * from finish();
rollback;
