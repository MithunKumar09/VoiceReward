# VoiceReward verification and operations

## Verification

| Area | Observed evidence |
| --- | --- |
| Reproducible setup | Node 24.24.0 and Supabase CLI 2.107.0. A clean lockfile install, fresh migrations and 14 seeded challenges, lint, typecheck, production build and browser recording smoke test passed. |
| Automated coverage | 30 unit tests, 145 pgTAP assertions, 16 integration tests, 9 browser storage tests and 17 simulated browser journey steps passed locally. |
| Physical capture | Desktop Windows Chrome at 30,000 ms and Android Chrome at 29,999 ms each played back and earned 100 XP. Profile deletion cleared audio in PostgreSQL while preserving the reward. |
| Recovery and integrity | Tests covered cross-tab onboarding, status-only reconnect, idempotent replay, a lost committed response, conflicting acceptance, the capacity ceiling, role isolation and erasure races. |
| Accessibility | Native 200% page zoom and keyboard focus passed at 303 usable CSS px. Chrome’s accessibility tree exposed the expected headings and control names. Screen-reader speech and unassisted usability remain unverified. |
| Performance | Three repeat cold mobile lab runs had 1.996 s median LCP. Two earlier lab runs took 3.66–3.93 s. Field performance and INP remain unverified. |
| Retention | A rollback-only rehearsal found 53 eligible rows, cleared 50 then 3, and preserved every reward. The exact 168-hour boundary qualified. |

The evidence covers local and isolated test environments unless explicitly labeled hosted. Device interruption and a live midnight race remain unverified. English is the approved release fallback while Kannada awaits fluent review.

## Hosted staging

The [Vercel HTTPS staging build](https://voicereward.vercel.app) uses [application commit `db5d941`](https://github.com/MithunKumar09/VoiceReward/commit/db5d941e479efe0eb6bb6b44ca601d4d02eecbe5). The production-mode build passed on Vercel Node 24.x. The hosted database has all three migrations and 14 prompts. The initial checks verified an HTTP 200 home page, per-request CSP nonces, microphone restricted to the site, no server-secret or test CAPTCHA markers in seven client scripts, no private schema access through PostgREST and browser-role RPC denial. The hosted project had zero accounts and recordings at verification time.

Anonymous signup and audio intake are closed. The operator needs to confirm the public contact and provider data preferences, configure production Turnstile, and install the server credential through the hosting dashboard. Complete the fresh-session hosted recording and erasure checks before sharing the URL for assessment.

The release checks reran all 17 local browser steps with simulated microphone input and all 16 integration tests. The first integration attempt passed 7 of 16 during local Auth and Docker timeouts. The isolated retry passed 16 of 16, and cleanup preserved the two original rewards with zero stored audio. The hosted migration run verified application under Supabase's delegated migration login.

## Deployment

Use the reviewed Supabase project and a Vercel Node.js 24.x build for the intended HTTPS origin. Apply the three versioned migrations and prompt seed. Expose `vr_api` through the Data API. Keep `vr_private` out of the exposed schemas. Confirm that browser roles have no access to the three RPCs or private data. Configure anonymous Auth with production Cloudflare Turnstile, matching the widget hostname and Supabase secret. Load server secrets through the providers’ environment settings.

Keep `SUBMISSIONS_ENABLED=false` while staging. Verify the operator contact, provider settings and HTTPS origin before enabling intake. Verify signup and an acceptance, including playback, consent, receipt and deletion, from a fresh browser. Confirm that audio is cleared and XP remains. Record the tested commit, migration versions, URL and operator for retention. [Supabase CAPTCHA](https://supabase.com/docs/guides/auth/auth-captcha) · [Turnstile widget management](https://developers.cloudflare.com/turnstile/get-started/widget-management/) · [Vercel Node.js runtimes](https://vercel.com/docs/functions/runtimes/node-js/node-js-versions)

Vercel serves the hosted app, Supabase provides Auth and stores accepted audio and XP, and Cloudflare Turnstile checks signup. The recording is used to demonstrate this flow. Local drafts and the anonymous session depend on the browser’s storage. Use the public operator address in Profile for verified account-erasure requests. Logical deletion from the live application has a separate lifecycle from provider backups.

## Retention

Profile deletion clears the matching audio and keeps XP and completion. The operator checks retention daily during reviewer access. Dry-run the number of eligible rows and estimated bytes before any update.

```sql
select count(*) as eligible_rows, coalesce(sum(byte_count), 0) as estimated_bytes
from vr_private.submissions
where audio_deleted_at is null
  and accepted_at <= statement_timestamp() - interval '168 hours';
```

For one batch, lock up to 50 eligible rows, recheck age and retention state during the update, and record only aggregate results. Repeat the dry run after the batch.

```sql
with candidates as (
  select id
  from vr_private.submissions
  where audio_deleted_at is null
    and accepted_at <= statement_timestamp() - interval '168 hours'
  order by accepted_at, id
  limit 50
  for update skip locked
), cleared as (
  update vr_private.submissions as s
  set audio_data = null, audio_deleted_at = statement_timestamp()
  from candidates as c
  where s.id = c.id
    and s.audio_deleted_at is null
    and s.accepted_at <= statement_timestamp() - interval '168 hours'
  returning s.byte_count
)
select count(*) as cleared_rows, coalesce(sum(byte_count), 0) as cleared_bytes
from cleared;
```

For verified full erasure, stop the account’s active operations, revoke sessions and hard-delete the Supabase Auth user through the administrative interface. The database cascade clears submissions and XP with the account. Verify the account and its rows are absent. Existing bearer tokens expire separately and cannot recreate an erased account’s history. Explain backup and inaccessible-browser-copy limits to the requester.

## Intake suspension and recovery

Run as the database owner. The same transaction lock is used by the submission acceptance RPC.

```sql
begin;
select pg_catalog.pg_advisory_xact_lock(8601001, 1);
revoke insert on vr_private.submissions from service_role;
commit;
```

Keep receipt reads and audio deletion available while addressing the incident. Restore the last compatible app deployment and verify existing rows, permissions and focused regression tests. Reopen intake after the operator confirms recovery.

```sql
begin;
select pg_catalog.pg_advisory_xact_lock(8601001, 1);
grant insert on vr_private.submissions to service_role;
commit;
```

Keep release credentials, raw audio, request tokens and provider secrets out of source control and diagnostic logs.
