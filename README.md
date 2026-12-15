# VoiceReward

VoiceReward is a speaking-practice demo for adults. Answer the daily prompt in a 10–30 second recording, listen before uploading, and earn 100 non-monetary XP for an accepted recording. Progress shows completed days, streaks, and level. Profile lets you delete uploaded audio while keeping earned XP.

**Reviewer access**

The [hosted staging build](https://voicereward.vercel.app) is live with anonymous signup and audio intake closed while production privacy and CAPTCHA settings are pending. The instructions below support a full local evaluation. See the [engineering explainer](docs/EXPLAINER.md), [verification and operations](docs/RELEASE.md), and [AI assistance disclosure](AI_USAGE.md).

## Screens

These captures show the local production build using Chrome’s simulated microphone and a temporary test account.

| Home | Recording | Review |
| --- | --- | --- |
| <img src="docs/screenshots/home.png" width="220" alt="Daily challenge and zero-XP dashboard"> | <img src="docs/screenshots/recording.png" width="220" alt="Active recording and stop action"> | <img src="docs/screenshots/review.png" width="220" alt="Saved recording, playback controls and upload consent"> |

| Confirmation | Progress | Profile |
| --- | --- | --- |
| <img src="docs/screenshots/confirmation.png" width="220" alt="Reward confirmation and earned XP"> | <img src="docs/screenshots/progress.png" width="220" alt="Progress dashboard with level, streaks and recent reward"> | <img src="docs/screenshots/profile.png" width="220" alt="Privacy settings, uploaded recording and Delete audio action"> |

## Architecture

```mermaid
flowchart LR
    Browser["Chrome · MediaRecorder"] --> Draft["IndexedDB · draft and upload intent"]
    Browser --> Auth["Supabase Auth · anonymous account + Turnstile"]
    Draft --> Routes["Next.js · authenticated route handlers"]
    Routes --> Media["WebM / Opus validation"]
    Routes --> RPC["vr_api · restricted RPCs"]
    RPC --> DB["vr_private · PostgreSQL challenges and submissions"]
```

Before sending audio, the browser persists the recording and an immutable upload intent. The server verifies the session and consent version, validates a bounded WebM/Opus stream, and calls the database using a server-only credential. PostgreSQL determines the challenge date in Asia/Kolkata and enforces one award per account per date. Audio and XP are fields on the same accepted submission row, so acceptance is atomic.

An interrupted upload can be reconciled using the original request ID. Reconnecting checks status and makes no automatic audio upload. The client can request an explicit retry of the same recording when it is safe. The application Data API exposes only `vr_api`, and browser roles have no execute rights on its three RPCs or access to the private tables. [Database and recovery details](docs/EXPLAINER.md#the-submission-boundary)

## Run locally on Windows

Use Node 24.24.0, the bundled npm, Supabase CLI 2.107.0, Docker, and Chrome. Chrome on Windows and Android was verified. Loopback works for a desktop microphone. Use an HTTPS origin or a temporary USB loopback for Android. Turnstile needs network access even when the app and database run locally.

1. With Node 24.24.0 installed in NVM for Windows, select it in a dedicated PowerShell session and install the lockfile.

   ```powershell
   $vrRuntime = Join-Path $env:NVM_HOME 'v24.24.0'
   $env:Path = "$vrRuntime;$env:Path"
   node --version
   npm.cmd --version
   supabase --version
   npm.cmd ci --strict-peer-deps
   ```

2. Create the ignored `supabase/.env` with `SUPABASE_AUTH_CAPTCHA_SECRET` set to Cloudflare’s published **always-passes testing secret**. The matching public test site key is already in `.env.example`. Start the local stack from the repository root. The checked-in configuration enables anonymous sign-in, Turnstile, migrations, and the challenge seed. [Cloudflare test credentials](https://developers.cloudflare.com/turnstile/troubleshooting/testing/) · [Supabase CAPTCHA configuration](https://supabase.com/docs/guides/auth/auth-captcha)

   ```powershell
   supabase start -x logflare,vector,mailpit,realtime,storage-api,imgproxy,edge-runtime,postgres-meta,studio,supavisor | Out-Null
   if ($LASTEXITCODE -ne 0) { throw 'Could not start local Supabase.' }
   ```

3. Write `.env.local` with the newly generated local credentials. This example is for a clean setup. It reads the status into memory without echoing credentials and enables intake for the local instance.

   ```powershell
   if (Test-Path -LiteralPath '.env.local') { throw '.env.local already exists.' }
   $vrStatus = @{}
   supabase status -o env 2>$null | ForEach-Object {
     if ($_ -match '^([A-Z0-9_]+)="([^"]*)"$') { $vrStatus[$Matches[1]] = $Matches[2] }
   }
   if ($LASTEXITCODE -ne 0 -or $vrStatus.API_URL -ne 'http://127.0.0.1:55431' -or
       -not $vrStatus.PUBLISHABLE_KEY -or -not $vrStatus.SECRET_KEY) {
     throw 'Expected the local VoiceReward project on port 55431.'
   }
   $vrTestSite = Get-Content -LiteralPath '.env.example' |
     Where-Object { $_ -like 'NEXT_PUBLIC_TURNSTILE_SITE_KEY=*' }
   @(
     "NEXT_PUBLIC_SUPABASE_URL=$($vrStatus.API_URL)"
     "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=$($vrStatus.PUBLISHABLE_KEY)"
     "SUPABASE_SECRET_KEY=$($vrStatus.SECRET_KEY)"
     $vrTestSite
     'APP_ORIGIN=http://127.0.0.1:3000'
     'SUBMISSIONS_ENABLED=true'
   ) | Set-Content -LiteralPath '.env.local' -Encoding ascii
   ```

4. Run `npm.cmd run dev` and open [the local app](http://127.0.0.1:3000). For a production-mode check, run `npm.cmd run build` followed by `npm.cmd start` instead. A fresh account should see the current prompt and zero XP.

| Configuration | Purpose |
| --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | Auth and server data gateway URL |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Browser Auth client key |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY` | Site key for the signup challenge |
| `SUPABASE_SECRET_KEY` | Server-only credential for restricted RPC calls |
| `APP_ORIGIN` | Exact browser origin allowed to mutate data |
| `SUBMISSIONS_ENABLED` | Explicit intake enablement. Defaults to disabled |
| `NEXT_PUBLIC_PRIVACY_CONTACT` | Dedicated public operator email displayed in Profile. Required by the release plan and optional locally |

## Verify

```powershell
npm.cmd run lint
npm.cmd run typecheck
npm.cmd test
npm.cmd run build
npm.cmd run test:db
npm.cmd run test:browser
npm.cmd run test:integration
npm.cmd run test:e2e
npm.cmd audit
```

Run database and browser fixtures only against an isolated local stack. The integration suite expects zero retained recordings and uses ports 3100–3103. E2E uses port 3200 and five anonymous test sign-ins per full run. The browser suites use the Windows Chrome executable defined in [the test harness](tests/e2e/browser.ts). Build before integration and E2E.

Local verification passed 30 unit tests, 145 pgTAP assertions, 16 integration tests, 9 IndexedDB browser checks, and all 17 simulated E2E steps. Separate real-microphone journeys on Windows Chrome and a physical Android phone verified recording, playback, consent, an XP award and immediate Profile audio deletion. Both reward rows retained 100 XP. Native 200% zoom, offline status recovery and the seven-day retention rehearsal also passed. See the [verification summary](docs/RELEASE.md#verification) for measurements and open checks.

## Privacy, retention and release

- Drafts stay in IndexedDB until upload consent. Chrome uses an anonymous account scoped to its browser storage. Clearing that storage can remove access to the account. XP has no cash value.
- Profile clears audio from the application row and keeps the completed day and XP. Full account erasure includes the XP history and uses a verified operator request. Database deletion records logical removal. Backup expiration follows the operator’s retention policy.
- The demo has a 512 KiB per-recording limit and a cap of 250 retained recordings. The manual retention target is seven elapsed days. The operator dry-runs the count and byte estimate and clears eligible audio in batches of at most 50, rechecking age and retention state on update.
- English is the approved release fallback. Kannada prompts and copy are prepared and the controls stay disabled pending fluent review.
- Release requires a dedicated operator contact, a suitable hosting plan, reviewed provider privacy settings, and production Turnstile credentials for the exact HTTPS origin. The hosted project uses the reviewed SQL migrations and seed with `vr_private` outside the Data API. Enable intake after the preview checks pass. Published test credentials are for local evaluation. [Hosting eligibility](https://vercel.com/docs/plans/hobby) · [Release and rollback procedure](docs/RELEASE.md#deployment)

If an integrity incident occurs, suspend acceptance at the database under the same advisory lock used to award XP. Existing receipts and audio deletion can stay available. Restore the last compatible application version and verify grants and existing submissions before reopening intake. [Suspension and reopening procedure](docs/RELEASE.md#intake-suspension-and-recovery)

At larger scale, move recordings to private object storage with independent retention from database backups. Keep the reward transaction in PostgreSQL and introduce an explicit pending object lifecycle and reconciliation before removing the current atomic database-backed path.
