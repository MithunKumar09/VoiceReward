-- M03: restricted invoker RPCs owned by vr_rpc_owner, executable only by service_role.
-- Callers supply a user UUID only after backend identity verification.
-- Shared constants are inlined because service_role may execute exactly these three functions:
--   consent version '2026-12-15', 100 XP, catalogue day zero 2026-01-01 IST, 14 prompts,
--   9,500-30,500 ms, 1-524,288 bytes (699,052 base64 characters), 250 retained recordings,
--   intake lock (8601001, 1), level thresholds 0 / 300 / 700 / 1,500 / 3,000 XP.

-- Temporary creation rights for the dedicated owner. Removed at the end of this migration.
grant usage, create on schema vr_api to vr_rpc_owner;
set role vr_rpc_owner;

create function vr_api.get_dashboard(p_user_id uuid, p_lookup_date date, p_request_id uuid)
returns jsonb
language plpgsql
volatile
security invoker
set search_path = pg_catalog, pg_temp
set lock_timeout = '2s'
as $$
declare
  c_consent constant text := '2026-12-15';
  c_day_zero constant date := date '2026-01-01';
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_today date;
  v_challenge smallint;
  v_row record;
  v_lookup jsonb;
  v_snapshot jsonb;
  v_pass integer;
begin
  if p_user_id is null then
    raise exception using errcode = '22004', message = 'get_dashboard: p_user_id is required';
  end if;
  if p_request_id is not null and p_lookup_date is null then
    raise exception using errcode = '22023', message = 'get_dashboard: p_request_id requires p_lookup_date';
  end if;
  v_today := (v_now at time zone 'Asia/Kolkata')::date;
  v_challenge := (((v_today - c_day_zero) % 14 + 14) % 14 + 1)::smallint;

  -- Ownership-scoped reconciliation. The request is checked before the date.
  -- An unresolved closed date waits for the intake lock, then re-reads before declaring expiry.
  if p_lookup_date is not null then
    for v_pass in 1..2 loop
      select s.challenge_date,
             (p_request_id is not null and s.request_id = p_request_id) as is_request,
             jsonb_build_object(
               'submissionId', s.id, 'challengeDate', s.challenge_date, 'challengeId', s.challenge_id,
               'prompt', jsonb_build_object('en', c.prompt_en, 'kn', c.prompt_kn),
               'languageCode', s.language_code, 'acceptedAt', s.accepted_at, 'xpAmount', s.xp_amount,
               'durationMs', s.duration_ms, 'audioDeleted', s.audio_deleted_at is not null) as receipt
        into v_row
        from vr_private.submissions s
        join vr_private.challenges c on c.id = s.challenge_id
       where s.user_id = p_user_id
         and (s.request_id = p_request_id or s.challenge_date = p_lookup_date)
       order by (p_request_id is not null and s.request_id = p_request_id) desc
       limit 1;
      if found then
        if v_row.is_request and v_row.challenge_date <> p_lookup_date then
          v_lookup := jsonb_build_object('status', 'request_conflict');
        else
          v_lookup := jsonb_build_object(
            'status', 'completed',
            'requestMatch', case when p_request_id is null then null else v_row.is_request end,
            'receipt', v_row.receipt);
        end if;
        exit;
      end if;
      if p_lookup_date > v_today then
        v_lookup := jsonb_build_object('status', 'future');
        exit;
      end if;
      if p_lookup_date = v_today then
        v_lookup := jsonb_build_object('status', 'open');
        exit;
      end if;
      if v_pass = 2 then
        v_lookup := jsonb_build_object('status', 'expired');
        exit;
      end if;
      perform pg_catalog.pg_advisory_xact_lock(8601001, 1);
    end loop;
  end if;

  -- One statement, one snapshot: totals, streaks, activity, recent rewards and retained audio agree.
  with owned as (
    select s.id, s.challenge_date, s.challenge_id, s.language_code, s.xp_amount, s.duration_ms,
           s.accepted_at, s.audio_deleted_at
      from vr_private.submissions s
     where s.user_id = p_user_id
  ),
  islands as (
    select max(challenge_date) as last_date, count(*)::integer as length
      from (select challenge_date,
                   challenge_date - (row_number() over (order by challenge_date))::integer as run
              from owned) r
     group by run
  ),
  totals as (
    select coalesce(sum(xp_amount), 0)::integer as total_xp from owned
  ),
  retained as (
    select count(*)::integer as retained_count
      from vr_private.submissions
     where audio_deleted_at is null
  )
  select jsonb_build_object(
    'serverNow', v_now,
    'today', v_today,
    'timeZone', 'Asia/Kolkata',
    'nextResetAt', ((v_today + 1)::timestamp at time zone 'Asia/Kolkata'),
    'challenge', (select jsonb_build_object('id', c.id, 'prompt', jsonb_build_object('en', c.prompt_en, 'kn', c.prompt_kn))
                    from vr_private.challenges c where c.id = v_challenge),
    'consentVersion', c_consent,
    'xpAmount', 100,
    'todayReceipt', (select jsonb_build_object(
                        'submissionId', o.id, 'challengeDate', o.challenge_date, 'challengeId', o.challenge_id,
                        'prompt', jsonb_build_object('en', c.prompt_en, 'kn', c.prompt_kn),
                        'languageCode', o.language_code, 'acceptedAt', o.accepted_at, 'xpAmount', o.xp_amount,
                        'durationMs', o.duration_ms, 'audioDeleted', o.audio_deleted_at is not null)
                       from owned o join vr_private.challenges c on c.id = o.challenge_id
                      where o.challenge_date = v_today),
    'totalXp', t.total_xp,
    'currentStreak', coalesce((select i.length from islands i where i.last_date >= v_today - 1
                                order by i.last_date desc limit 1), 0),
    'bestStreak', coalesce((select max(i.length) from islands i), 0),
    'level', case when t.total_xp >= 3000 then 5 when t.total_xp >= 1500 then 4
                  when t.total_xp >= 700 then 3 when t.total_xp >= 300 then 2 else 1 end,
    'activity', (select jsonb_agg(jsonb_build_object(
                          'date', v_today - 6 + g.i,
                          'completed', exists (select 1 from owned o where o.challenge_date = v_today - 6 + g.i))
                        order by g.i)
                   from pg_catalog.generate_series(0, 6) as g(i)),
    'recentRewards', coalesce((select jsonb_agg(jsonb_build_object(
                                        'submissionId', r.id, 'challengeDate', r.challenge_date,
                                        'xpAmount', r.xp_amount, 'acceptedAt', r.accepted_at)
                                      order by r.accepted_at desc)
                                 from (select * from owned order by accepted_at desc limit 3) r), '[]'::jsonb),
    'retainedRecordings', coalesce((select jsonb_agg(jsonb_build_object(
                                             'submissionId', o.id, 'challengeDate', o.challenge_date)
                                           order by o.challenge_date desc)
                                      from owned o where o.audio_deleted_at is null), '[]'::jsonb),
    'intakeOpen', pg_catalog.has_any_column_privilege('vr_private.submissions', 'INSERT')
                  and (select retained_count < 250 from retained),
    'intakeReason', case
                      when not pg_catalog.has_any_column_privilege('vr_private.submissions', 'INSERT') then 'intake_disabled'
                      when (select retained_count >= 250 from retained) then 'capacity_reached'
                    end
  )
  into v_snapshot
  from totals t;

  return v_snapshot || jsonb_build_object('lookup', v_lookup);
end
$$;

create function vr_api.accept_submission(
  p_user_id uuid,
  p_request_id uuid,
  p_expected_date date,
  p_challenge_id smallint,
  p_language_code text,
  p_consent_version text,
  p_duration_ms integer,
  p_audio_base64 text
)
returns jsonb
language plpgsql
volatile
security invoker
set search_path = pg_catalog, pg_temp
set lock_timeout = '2s'
as $$
declare
  c_consent constant text := '2026-12-15';
  c_day_zero constant date := date '2026-01-01';
  v_bytes bytea;
  v_eligibility_at timestamptz;
  v_today date;
  v_challenge smallint;
  v_inserted uuid;
  v_row record;
  v_pass integer;
begin
  if p_user_id is null or p_request_id is null or p_expected_date is null or p_challenge_id is null
     or p_language_code is null or p_consent_version is null or p_duration_ms is null or p_audio_base64 is null then
    raise exception using errcode = '22004', message = 'accept_submission: a required parameter is null';
  end if;
  if p_language_code not in ('en', 'kn') or p_consent_version = ''
     or p_consent_version <> pg_catalog.btrim(p_consent_version) then
    raise exception using errcode = '22023', message = 'accept_submission: invalid parameter';
  end if;

  -- Bound the encoded value before decoding, then bound the decoded bytes.
  if pg_catalog.length(p_audio_base64) > 699052 then
    return jsonb_build_object('outcome', 'invalid_audio');
  end if;
  v_bytes := pg_catalog.decode(p_audio_base64, 'base64');
  if pg_catalog.octet_length(v_bytes) not between 1 and 524288 then
    return jsonb_build_object('outcome', 'invalid_audio');
  end if;

  -- Pass 1 reads existing outcomes without locking. Pass 2 repeats the read under the intake lock
  -- and may insert. Pass 3 reads the committed winner after the insert or a suppressed conflict.
  -- Every read is a fresh statement, so READ COMMITTED sees transactions committed meanwhile.
  for v_pass in 1..3 loop
    select s.id,
           s.request_id = p_request_id as is_request,
           s.challenge_date, s.challenge_id, s.language_code, s.consent_version, s.duration_ms, s.byte_count,
           s.audio_deleted_at is not null as audio_deleted,
           case when s.request_id = p_request_id and s.audio_deleted_at is null and v_inserted is null
                then s.audio_data = v_bytes end as same_bytes,
           jsonb_build_object(
             'submissionId', s.id, 'challengeDate', s.challenge_date, 'challengeId', s.challenge_id,
             'prompt', jsonb_build_object('en', c.prompt_en, 'kn', c.prompt_kn),
             'languageCode', s.language_code, 'acceptedAt', s.accepted_at, 'xpAmount', s.xp_amount,
             'durationMs', s.duration_ms, 'audioDeleted', s.audio_deleted_at is not null) as receipt
      into v_row
      from vr_private.submissions s
      join vr_private.challenges c on c.id = s.challenge_id
     where s.user_id = p_user_id
       and (s.request_id = p_request_id or s.challenge_date = p_expected_date)
     order by (s.request_id = p_request_id) desc
     limit 1;

    if found then
      if v_row.id = v_inserted then
        return jsonb_build_object('outcome', 'accepted', 'requestMatch', true, 'receipt', v_row.receipt);
      end if;
      if not v_row.is_request then
        return jsonb_build_object('outcome', 'already_completed', 'requestMatch', false, 'receipt', v_row.receipt);
      end if;
      -- Same request: immutable metadata must match, and retained bytes must be identical.
      -- After deletion only the retained metadata, including byte count and duration, is compared.
      if v_row.challenge_date = p_expected_date and v_row.challenge_id = p_challenge_id
         and v_row.language_code = p_language_code and v_row.consent_version = p_consent_version
         and v_row.duration_ms = p_duration_ms and v_row.byte_count = pg_catalog.octet_length(v_bytes)
         and (v_row.audio_deleted or v_row.same_bytes) then
        return jsonb_build_object('outcome', 'replayed', 'requestMatch', true, 'receipt', v_row.receipt);
      end if;
      return jsonb_build_object('outcome', 'request_conflict');
    end if;

    if v_pass = 3 then
      raise exception 'accept_submission: insert conflict without a visible winner';
    end if;

    if v_pass = 1 then
      perform pg_catalog.pg_advisory_xact_lock(8601001, 1);
      continue;
    end if;

    -- Pass 2, under the lock with no visible outcome. Capture the eligibility instant exactly once.
    v_eligibility_at := pg_catalog.clock_timestamp();
    v_today := (v_eligibility_at at time zone 'Asia/Kolkata')::date;
    if p_expected_date < v_today then
      return jsonb_build_object('outcome', 'challenge_expired');
    end if;
    v_challenge := (((v_today - c_day_zero) % 14 + 14) % 14 + 1)::smallint;
    if p_expected_date > v_today or p_challenge_id <> v_challenge then
      return jsonb_build_object('outcome', 'challenge_mismatch');
    end if;
    if p_consent_version <> c_consent then
      return jsonb_build_object('outcome', 'consent_required');
    end if;
    if p_duration_ms not between 9500 and 30500 then
      return jsonb_build_object('outcome', 'invalid_audio');
    end if;
    -- The insertion grant is the authoritative intake switch across deployments.
    if not pg_catalog.has_any_column_privilege('vr_private.submissions', 'INSERT') then
      return jsonb_build_object('outcome', 'intake_disabled');
    end if;
    if (select count(*) from vr_private.submissions where audio_deleted_at is null) >= 250 then
      return jsonb_build_object('outcome', 'capacity_reached');
    end if;

    begin
      insert into vr_private.submissions (
        user_id, challenge_date, challenge_id, request_id, language_code, xp_amount, duration_ms,
        mime_type, byte_count, audio_data, consent_version, accepted_at)
      values (
        p_user_id, v_today, v_challenge, p_request_id, p_language_code, 100, p_duration_ms,
        'audio/webm', pg_catalog.octet_length(v_bytes), v_bytes, p_consent_version, v_eligibility_at)
      on conflict do nothing
      returning id into v_inserted;
    exception when insufficient_privilege then
      -- A revoke committed while this transaction waited for the intake lock can be invisible to the
      -- privilege check above: an advisory lock does not process catalog invalidations. Locking the table
      -- for the insert does, so its refusal is the authoritative suspension signal.
      return jsonb_build_object('outcome', 'intake_disabled');
    end;
  end loop;
end
$$;

create function vr_api.delete_submission_audio(p_user_id uuid, p_submission_id uuid)
returns jsonb
language plpgsql
volatile
security invoker
set search_path = pg_catalog, pg_temp
set lock_timeout = '2s'
as $$
declare
  v_deleted_at timestamptz;
begin
  if p_user_id is null or p_submission_id is null then
    raise exception using errcode = '22004', message = 'delete_submission_audio: a required parameter is null';
  end if;

  update vr_private.submissions
     set audio_data = null,
         audio_deleted_at = greatest(pg_catalog.clock_timestamp(), accepted_at)
   where id = p_submission_id
     and user_id = p_user_id
     and audio_deleted_at is null
  returning audio_deleted_at into v_deleted_at;
  if found then
    return jsonb_build_object('outcome', 'deleted', 'audioDeletedAt', v_deleted_at);
  end if;

  select audio_deleted_at into v_deleted_at
    from vr_private.submissions
   where id = p_submission_id and user_id = p_user_id;
  if found then
    return jsonb_build_object('outcome', 'already_deleted', 'audioDeletedAt', v_deleted_at);
  end if;
  -- Missing and other-account records are indistinguishable.
  return jsonb_build_object('outcome', 'not_found');
end
$$;

revoke all on function vr_api.get_dashboard(uuid, date, uuid) from public, anon, authenticated;
revoke all on function vr_api.accept_submission(uuid, uuid, date, smallint, text, text, integer, text)
  from public, anon, authenticated;
revoke all on function vr_api.delete_submission_audio(uuid, uuid) from public, anon, authenticated;
grant execute on function vr_api.get_dashboard(uuid, date, uuid) to service_role;
grant execute on function vr_api.accept_submission(uuid, uuid, date, smallint, text, text, integer, text)
  to service_role;
grant execute on function vr_api.delete_submission_audio(uuid, uuid) to service_role;

-- Restore the migration administrator for schema cleanup and migration history.
set role postgres;
revoke create, usage on schema vr_api from vr_rpc_owner;
