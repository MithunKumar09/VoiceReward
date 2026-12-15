-- AMT-11 and section 5 invariants: constraints and the write guard reject invalid rows and transitions.
begin;
create extension if not exists pgtap with schema extensions;
select plan(18);

insert into auth.users (id, aud, role, is_anonymous)
values ('20000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', true);

-- A valid template row for today's IST date, inserted by the administrator.
create temporary table t_valid as
select '20000000-0000-4000-8000-000000000001'::uuid as user_id, d as challenge_date,
       (((d - date '2026-01-01') % 14 + 14) % 14 + 1)::smallint as challenge_id,
       now() as accepted_at
  from (select (now() at time zone 'Asia/Kolkata')::date as d) x;

prepare ins(uuid, date, smallint, uuid, text, smallint, integer, text, integer, bytea, text, timestamptz, timestamptz) as
insert into vr_private.submissions (user_id, challenge_date, challenge_id, request_id, language_code, xp_amount,
  duration_ms, mime_type, byte_count, audio_data, consent_version, accepted_at, audio_deleted_at)
values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13);

select throws_ok(format('execute ins(%L, %L, %s, gen_random_uuid(), %L, 50, 12000, %L, 2, %L, %L, %L, null)',
  user_id, challenge_date, challenge_id, 'en', 'audio/webm', '\x0102', '2026-12-15', accepted_at), '23514', null,
  'xp other than 100 rejected') from t_valid;
select throws_ok(format('execute ins(%L, %L, %s, gen_random_uuid(), %L, 100, 9499, %L, 2, %L, %L, %L, null)',
  user_id, challenge_date, challenge_id, 'en', 'audio/webm', '\x0102', '2026-12-15', accepted_at), '23514', null,
  'duration below 9,500 rejected') from t_valid;
select throws_ok(format('execute ins(%L, %L, %s, gen_random_uuid(), %L, 100, 30501, %L, 2, %L, %L, %L, null)',
  user_id, challenge_date, challenge_id, 'en', 'audio/webm', '\x0102', '2026-12-15', accepted_at), '23514', null,
  'duration above 30,500 rejected') from t_valid;
select throws_ok(format('execute ins(%L, %L, %s, gen_random_uuid(), %L, 100, 12000, %L, 2, %L, %L, %L, null)',
  user_id, challenge_date, challenge_id, 'fr', 'audio/webm', '\x0102', '2026-12-15', accepted_at), '23514', null,
  'unsupported language rejected') from t_valid;
select throws_ok(format('execute ins(%L, %L, %s, gen_random_uuid(), %L, 100, 12000, %L, 2, %L, %L, %L, null)',
  user_id, challenge_date, challenge_id, 'en', 'audio/ogg', '\x0102', '2026-12-15', accepted_at), '23514', null,
  'non-canonical MIME rejected') from t_valid;
select throws_ok(format('execute ins(%L, %L, %s, gen_random_uuid(), %L, 100, 12000, %L, 3, %L, %L, %L, null)',
  user_id, challenge_date, challenge_id, 'en', 'audio/webm', '\x0102', '2026-12-15', accepted_at), '23514', null,
  'stored length must equal byte count') from t_valid;
select throws_ok(format('execute ins(%L, %L, %s, gen_random_uuid(), %L, 100, 12000, %L, 2, %L, %L, %L, null)',
  user_id, challenge_date - 1, challenge_id, 'en', 'audio/webm', '\x0102', '2026-12-15', accepted_at), '23514', null,
  'date must equal IST date of acceptance') from t_valid;
select throws_ok(format('execute ins(%L, %L, %s, gen_random_uuid(), %L, 100, 12000, %L, 2, %L, %L, %L, null)',
  user_id, challenge_date, challenge_id % 14 + 1, 'en', 'audio/webm', '\x0102', '2026-12-15', accepted_at), '23514', null,
  'challenge must match date rotation') from t_valid;
select throws_ok(format('execute ins(%L, %L, %s, gen_random_uuid(), %L, 100, 12000, %L, 2, %L, %L, %L, null)',
  user_id, challenge_date, challenge_id, 'en', 'audio/webm', '\x0102', ' 2026-12-15', accepted_at), '23514', null,
  'untrimmed consent rejected') from t_valid;
select throws_ok(format('execute ins(%L, %L, %s, gen_random_uuid(), %L, 100, 12000, %L, 2, null, %L, %L, null)',
  user_id, challenge_date, challenge_id, 'en', 'audio/webm', '2026-12-15', accepted_at), '23514',
  'submission must retain audio at acceptance', 'both audio fields null rejected') from t_valid;
select throws_ok(format('execute ins(%L, %L, %s, gen_random_uuid(), %L, 100, 12000, %L, 2, null, %L, %L, %L)',
  user_id, challenge_date, challenge_id, 'en', 'audio/webm', '2026-12-15', accepted_at, accepted_at), '23514',
  'submission must retain audio at acceptance', 'acceptance in deleted state rejected') from t_valid;
select throws_ok(format('execute ins(null, %L, %s, gen_random_uuid(), %L, 100, 12000, %L, 2, %L, %L, %L, null)',
  challenge_date, challenge_id, 'en', 'audio/webm', '\x0102', '2026-12-15', accepted_at), '23502', null,
  'null owner rejected') from t_valid;
select throws_ok(format('execute ins(gen_random_uuid(), %L, %s, gen_random_uuid(), %L, 100, 12000, %L, 2, %L, %L, %L, null)',
  challenge_date, challenge_id, 'en', 'audio/webm', '\x0102', '2026-12-15', accepted_at), '23503', null,
  'missing account rejected by the foreign key') from t_valid;

-- Post-acceptance transitions.
select lives_ok(format('execute ins(%L, %L, %s, %L, %L, 100, 12000, %L, 2, %L, %L, %L, null)',
  user_id, challenge_date, challenge_id, '20000000-0000-4000-8000-0000000000aa', 'en', 'audio/webm', '\x0102',
  '2026-12-15', accepted_at), 'valid retained row accepted') from t_valid;
select throws_ok($$update vr_private.submissions set audio_data = '\x0304'
                   where request_id = '20000000-0000-4000-8000-0000000000aa'$$, '23514', 'retained audio may only be deleted',
                 'recording cannot be overwritten');
select throws_ok($$update vr_private.submissions set xp_amount = 100, language_code = 'kn'
                   where request_id = '20000000-0000-4000-8000-0000000000aa'$$, '23514', 'submission identity is immutable',
                 'reward identity cannot change');
select lives_ok($$update vr_private.submissions set audio_data = null, audio_deleted_at = now()
                  where request_id = '20000000-0000-4000-8000-0000000000aa'$$, 'retained audio can be deleted');
select throws_ok($$update vr_private.submissions set audio_data = '\x0102', audio_deleted_at = null
                   where request_id = '20000000-0000-4000-8000-0000000000aa'$$, '23514', 'deleted audio cannot change',
                 'deleted audio cannot be restored');

-- Service-role row deletion and identity updates are denied by grants; see 01_access.

select * from finish();
rollback;
