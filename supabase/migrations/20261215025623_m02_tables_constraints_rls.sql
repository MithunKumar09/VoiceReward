-- M02: private tables, integrity constraints, indexes, write guard and row level security.

create table vr_private.challenges (
  id smallint primary key,
  prompt_en text not null,
  prompt_kn text not null,
  constraint challenges_id_range check (id between 1 and 14),
  constraint challenges_prompt_en_nonblank check (prompt_en <> '' and prompt_en = pg_catalog.btrim(prompt_en)),
  constraint challenges_prompt_kn_nonblank check (prompt_kn <> '' and prompt_kn = pg_catalog.btrim(prompt_kn))
);

create table vr_private.submissions (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  challenge_date date not null,
  challenge_id smallint not null references vr_private.challenges (id),
  request_id uuid not null,
  language_code text not null,
  xp_amount smallint not null,
  duration_ms integer not null,
  mime_type text not null,
  byte_count integer not null,
  audio_data bytea,
  consent_version text not null,
  accepted_at timestamptz not null,
  audio_deleted_at timestamptz,
  constraint submissions_user_date_key unique (user_id, challenge_date),
  constraint submissions_user_request_key unique (user_id, request_id),
  constraint submissions_language_code check (language_code in ('en', 'kn')),
  constraint submissions_xp_amount check (xp_amount = 100),
  constraint submissions_duration_ms check (duration_ms between 9500 and 30500),
  constraint submissions_mime_type check (mime_type = 'audio/webm'),
  constraint submissions_byte_count check (byte_count between 1 and 524288),
  constraint submissions_consent_version check (consent_version <> '' and consent_version = pg_catalog.btrim(consent_version)),
  -- The date is the Asia/Kolkata calendar date of the eligibility instant.
  constraint submissions_date_matches_acceptance
    check (challenge_date = (accepted_at at time zone 'Asia/Kolkata')::date),
  -- Deterministic catalogue rotation: day zero is 1 January 2026 IST.
  constraint submissions_challenge_matches_date
    check (challenge_id = (((challenge_date - date '2026-01-01') % 14 + 14) % 14 + 1)),
  -- Exactly two audio states. Every branch is null-safe, so unknown results cannot pass.
  constraint submissions_audio_state check (
    (audio_data is not null and audio_deleted_at is null and pg_catalog.octet_length(audio_data) = byte_count)
    or (audio_data is null and audio_deleted_at is not null and audio_deleted_at >= accepted_at)
  )
);

create index submissions_retained_accepted_at_idx
  on vr_private.submissions (accepted_at)
  where audio_deleted_at is null;

-- Acceptance must retain bytes. Afterwards only retained audio may become deleted audio.
-- Recordings are never overwritten or restored, and reward identity never changes.
create function vr_private.guard_submission_write()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog, pg_temp
as $$
begin
  if tg_op = 'INSERT' then
    if new.audio_data is null or new.audio_deleted_at is not null then
      raise exception using errcode = '23514', message = 'submission must retain audio at acceptance';
    end if;
    return new;
  end if;

  if (new.id, new.user_id, new.challenge_date, new.challenge_id, new.request_id, new.language_code,
      new.xp_amount, new.duration_ms, new.mime_type, new.byte_count, new.consent_version, new.accepted_at)
     is distinct from
     (old.id, old.user_id, old.challenge_date, old.challenge_id, old.request_id, old.language_code,
      old.xp_amount, old.duration_ms, old.mime_type, old.byte_count, old.consent_version, old.accepted_at) then
    raise exception using errcode = '23514', message = 'submission identity is immutable';
  end if;
  if old.audio_deleted_at is not null then
    raise exception using errcode = '23514', message = 'deleted audio cannot change';
  end if;
  if new.audio_deleted_at is null or new.audio_data is not null then
    raise exception using errcode = '23514', message = 'retained audio may only be deleted';
  end if;
  return new;
end
$$;

revoke all on function vr_private.guard_submission_write() from public, anon, authenticated, service_role;

create trigger submissions_guard_write
  before insert or update on vr_private.submissions
  for each row execute function vr_private.guard_submission_write();

alter table vr_private.challenges enable row level security;
alter table vr_private.submissions enable row level security;

-- Explicit grants. Browser roles receive nothing. The service role reads, inserts while intake is open
-- and may update only the two audio columns. It cannot delete rows or change the catalogue.
revoke all on table vr_private.challenges from public, anon, authenticated, service_role;
revoke all on table vr_private.submissions from public, anon, authenticated, service_role;
grant select on table vr_private.challenges to service_role;
grant select, insert on table vr_private.submissions to service_role;
grant update (audio_data, audio_deleted_at) on table vr_private.submissions to service_role;
