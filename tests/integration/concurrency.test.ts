// Phase 2 correctness under real overlapping transactions: identical and competing races, the global retained
// ceiling, lock timeouts, lock-before-clock ordering, intake suspension racing queued requests, and audio
// deletion authorization. Audio is synthetic. Fixture accounts are inserted directly and removed afterwards.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { buildWebm } from '../fixtures/webm.ts';
import {
  createTestUser, deleteUsers, insertFixtureUsers, insertHistory, loadLocalEnv, removeFixtureUsers, retainedCount,
  rpc, sql, sqlSession, startServer, waitForIntakeLock, type LocalEnv, type Server
} from './helpers.ts';

const PORT = 3102;
const CLOSED_PORT = 3103;
const CONSENT = '2026-12-15';
let env: LocalEnv;
let server: Server;
const realUsers: string[] = [];
const fixtureUsers: string[] = [];

before(async () => {
  env = loadLocalEnv();
  assert.equal(retainedCount(), 0, 'tests need an empty local database');
  server = await startServer(PORT, { SUBMISSIONS_ENABLED: 'true' });
});
after(async () => {
  // Always restore the intake grant, then remove every account this file created.
  sql('grant insert on table vr_private.submissions to service_role;');
  await server.stop();
  removeFixtureUsers(fixtureUsers);
  await deleteUsers(env, realUsers);
  assert.equal(retainedCount(), 0);
});

async function realUser() {
  const user = await createTestUser(env);
  realUsers.push(user.userId);
  return user;
}

function fixtures(count: number): string[] {
  const ids = insertFixtureUsers(count);
  fixtureUsers.push(...ids);
  return ids;
}

async function today(userId: string): Promise<{ date: string; challengeId: number }> {
  const result = await rpc(env, 'get_dashboard', { p_user_id: userId, p_lookup_date: null, p_request_id: null });
  const body = result.body as { today: string; challenge: { id: number } };
  return { date: body.today, challengeId: body.challenge.id };
}

function acceptArgs(userId: string, day: { date: string; challengeId: number }, requestId = crypto.randomUUID()) {
  return {
    p_user_id: userId, p_request_id: requestId, p_expected_date: day.date, p_challenge_id: day.challengeId,
    p_language_code: 'en', p_consent_version: CONSENT, p_duration_ms: 12_000, p_audio_base64: Buffer.from(crypto.randomUUID()).toString('base64')
  };
}

function outcome(result: { body: unknown }): unknown {
  return (result.body as { outcome?: unknown }).outcome;
}

function headers(day: { date: string; challengeId: number }, requestId: string, extra: Record<string, string> = {}) {
  return {
    'Content-Type': 'audio/webm', Origin: server.origin, 'Idempotency-Key': requestId, 'X-Challenge-Date': day.date,
    'X-Challenge-Id': String(day.challengeId), 'X-Response-Language': 'en', 'X-Consent-Version': CONSENT, 'X-Consent-Accepted': 'true', ...extra
  };
}

async function post(token: string, day: { date: string; challengeId: number }, requestId: string, body: Uint8Array<ArrayBuffer>, extra: Record<string, string> = {}, origin = server.origin) {
  const response = await fetch(origin + '/api/submissions', {
    method: 'POST', body, headers: { ...headers(day, requestId, extra), Authorization: `Bearer ${token}`, Origin: origin }
  });
  return { status: response.status, json: await response.json() as Record<string, unknown> };
}

function rowsFor(userId: string): string[][] {
  return sql(`select id, xp_amount, user_id, audio_data is null, audio_deleted_at is not null from vr_private.submissions where user_id = '${userId}'`);
}

test('RW07/RW14: ten identical concurrent uploads award once; tampered owner and XP headers are ignored', async () => {
  const user = await realUser();
  const stranger = fixtures(1)[0] ?? '';
  const day = await today(user.userId);
  const audio = buildWebm({ count: 200 });
  const requestId = crypto.randomUUID();
  const results = await Promise.all(Array.from({ length: 10 }, () =>
    post(user.accessToken, day, requestId, audio, { 'X-User-Id': stranger, 'X-XP-Amount': '1000', 'X-Owner': stranger })));
  const statuses = results.map(result => result.status).sort();
  assert.deepEqual(statuses, [200, 200, 200, 200, 200, 200, 200, 200, 200, 201]);
  const receipts = new Set(results.map(result => JSON.stringify(result.json.receipt)));
  assert.equal(receipts.size, 1, 'every caller sees the same receipt');
  assert.deepEqual(results.map(result => result.json.outcome).filter(value => value === 'accepted'), ['accepted']);
  const rows = rowsFor(user.userId);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.[1], '100');
  assert.equal(rowsFor(stranger).length, 0);
});

test('RW08: ten different concurrent recordings by one account yield one winner and no extra XP', async () => {
  const user = await realUser();
  const day = await today(user.userId);
  const results = await Promise.all(Array.from({ length: 10 }, (_, i) =>
    post(user.accessToken, day, crypto.randomUUID(), buildWebm({ count: 184 + i }))));
  assert.equal(results.filter(result => result.status === 201).length, 1);
  const losers = results.filter(result => result.status === 200);
  assert.equal(losers.length, 9);
  for (const loser of losers) {
    assert.equal(loser.json.outcome, 'already_completed');
    assert.equal(loser.json.requestMatch, false);
  }
  assert.equal(new Set(results.map(result => JSON.stringify(result.json.receipt))).size, 1);
  assert.equal(rowsFor(user.userId).length, 1);
});

test('PR05 / AMT-05–07: erasure wins in both orders and the old bearer cannot recreate history', async () => {
  const audio = buildWebm({ count: 200 });
  for (const eraseFirst of [false, true]) {
    const { userId, accessToken } = await realUser();
    const day = await today(userId);
    const requestId = crypto.randomUUID();
    const args = acceptArgs(userId, day, requestId);
    const lock = eraseFirst
      ? 'pg_advisory_xact_lock(8601001, 1)'
      : 'pg_advisory_xact_lock(8601001, 2)';
    const hold = sqlSession(`
      begin;
      ${eraseFirst ? '' : `set local role service_role;
      select vr_api.accept_submission('${userId}', '${requestId}', '${day.date}', ${String(day.challengeId)}::smallint,
        'en', '${CONSENT}', 12000, '${args.p_audio_base64}')->>'outcome';`}
      select ${lock};
      select pg_sleep(1.1);
      commit;
    `);
    try {
      if (eraseFirst) {
        await waitForIntakeLock();
        const delayed = rpc(env, 'accept_submission', args);
        // Confirm the already-verified call is waiting before hard-deleting the Auth parent.
        const deadline = Date.now() + 900;
        while (sql("select count(*) from pg_locks where locktype='advisory' and classid=8601001 and objid=1 and not granted")[0]?.[0] !== '1') {
          assert.ok(Date.now() < deadline, 'acceptance must wait behind the erasure rehearsal lock');
          await new Promise(resolve => setTimeout(resolve, 25));
        }
        await deleteUsers(env, [userId]);
        await hold;
        const rejected = await delayed;
        assert.equal((rejected.body as { code?: string }).code, '23503');
      } else {
        const deadline = Date.now() + 2_000;
        while (sql("select count(*) from pg_locks where locktype='advisory' and classid=8601001 and objid=2 and granted")[0]?.[0] !== '1') {
          assert.ok(Date.now() < deadline, 'acceptance must hold before erasure begins');
          await new Promise(resolve => setTimeout(resolve, 25));
        }
        const erasing = deleteUsers(env, [userId]);
        assert.match(await hold, /accepted/);
        await erasing;
      }
      const staleUpload = await post(accessToken, day, crypto.randomUUID(), audio);
      assert.equal(staleUpload.status, 401);
      const staleDashboard = await fetch(server.origin + '/api/dashboard', { headers: { Authorization: `Bearer ${accessToken}` } });
      assert.equal(staleDashboard.status, 401);
      assert.deepEqual(sql(`select (select count(*) from auth.users where id = '${userId}'),
        (select count(*) from vr_private.submissions where user_id = '${userId}')`), [['0', '0']]);
    } finally {
      await hold;
      // The suite cleanup also handles a failure before the admin deletion.
      if (sql(`select count(*) from auth.users where id = '${userId}'`)[0]?.[0] === '0') {
        realUsers.splice(realUsers.indexOf(userId), 1);
      }
    }
  }
});

test('CP01-05/CP09: the 250 retained ceiling admits exactly one of ten competitors and reopens after deletion', async () => {
  const [history, ...competitors] = fixtures(13);
  assert.ok(history);
  const baseline = retainedCount();
  insertHistory(history, 249 - baseline);
  assert.equal(retainedCount(), 249);
  const day = await today(history);
  try {

  const race = await Promise.all(competitors.slice(0, 10).map(id => rpc(env, 'accept_submission', acceptArgs(id, day))));
  const outcomes = race.map(outcome).sort();
  assert.deepEqual(outcomes, ['accepted', ...Array<string>(9).fill('capacity_reached')]);
  assert.equal(retainedCount(), 250);

  // At the ceiling: replay and deletion still work; new acceptance is refused.
  const winnerIndex = race.findIndex(result => outcome(result) === 'accepted');
  const winner = competitors[winnerIndex] ?? '';
  const winnerRow = sql(`select request_id from vr_private.submissions where user_id = '${winner}'`)[0]?.[0] ?? '';
  const replayArgs = { ...acceptArgs(winner, day, winnerRow) };
  replayArgs.p_audio_base64 = sql(`select encode(audio_data, 'base64') from vr_private.submissions where user_id = '${winner}'`)[0]?.[0] ?? '';
  assert.equal(outcome(await rpc(env, 'accept_submission', replayArgs)), 'replayed');
  const late = competitors[10] ?? '';
  assert.equal(outcome(await rpc(env, 'accept_submission', acceptArgs(late, day))), 'capacity_reached');
  const dashboard = (await rpc(env, 'get_dashboard', { p_user_id: late, p_lookup_date: null, p_request_id: null })).body as { intakeOpen: boolean; intakeReason: string };
  assert.deepEqual([dashboard.intakeOpen, dashboard.intakeReason], [false, 'capacity_reached']);

  const oldest = sql(`select id from vr_private.submissions where user_id = '${history}' order by challenge_date limit 1`)[0]?.[0] ?? '';
  assert.equal(outcome(await rpc(env, 'delete_submission_audio', { p_user_id: history, p_submission_id: oldest })), 'deleted');
  assert.equal(retainedCount(), 249, 'deleted audio frees a retained slot while keeping the row');
  assert.equal(Number(sql(`select count(*) from vr_private.submissions where user_id = '${history}'`)[0]?.[0]), 249 - baseline);

  assert.equal(outcome(await rpc(env, 'accept_submission', acceptArgs(late, day))), 'accepted');
  assert.equal(outcome(await rpc(env, 'accept_submission', acceptArgs(competitors[11] ?? '', day))), 'capacity_reached');
  } finally {
    // Release the ceiling even on failure so later tests are not affected.
    removeFixtureUsers([history, ...competitors]);
    fixtureUsers.splice(0, fixtureUsers.length, ...fixtureUsers.filter(id => id !== history && !competitors.includes(id)));
  }
  assert.equal(retainedCount(), baseline);
});

test('CP08: a lock wait beyond two seconds fails safely as retryable and the same request succeeds later', async () => {
  const user = await realUser();
  const day = await today(user.userId);
  const holder = sqlSession(`begin; select pg_advisory_xact_lock(8601001, 1); select pg_sleep(3.5); commit;`);
  await waitForIntakeLock();
  const requestId = crypto.randomUUID();
  const audio = buildWebm({ count: 190 });
  const started = Date.now();
  const blocked = await post(user.accessToken, day, requestId, audio);
  const waited = Date.now() - started;
  assert.equal(blocked.status, 503);
  assert.deepEqual([(blocked.json.error as { code: string }).code, (blocked.json.error as { retryable: boolean }).retryable], ['TEMPORARY_FAILURE', true]);
  assert.ok(waited >= 1_900, `waited ${String(waited)} ms for the lock`);
  assert.equal(rowsFor(user.userId).length, 0, 'the timed-out transaction committed nothing');
  await holder;
  const retried = await post(user.accessToken, day, requestId, audio);
  assert.equal(retried.status, 201);
});

test('lock before clock: a request queued behind the intake lock takes its eligibility instant after the wait', async () => {
  const [user] = fixtures(1);
  assert.ok(user);
  const day = await today(user);
  const holder = sqlSession(`begin; select pg_advisory_xact_lock(8601001, 1); select pg_sleep(1.2); select 'released=' || clock_timestamp(); commit;`);
  await waitForIntakeLock();
  const queued = await rpc(env, 'accept_submission', acceptArgs(user, day));
  const releasedAt = (await holder).split('\n').find(line => line.startsWith('released='))?.slice('released='.length).trim() ?? '';
  assert.equal(outcome(queued), 'accepted');
  const acceptedAt = (queued.body as { receipt: { acceptedAt: string } }).receipt.acceptedAt;
  // Compare in PostgreSQL: microsecond precision and its own offset format.
  assert.equal(sql(`select '${acceptedAt}'::timestamptz >= '${releasedAt}'::timestamptz`)[0]?.[0], 't',
    `accepted ${acceptedAt} must not precede lock release ${releasedAt}`);
});

test('AMT-08/AMT-10: suspension committed under the intake lock refuses every queued request; reads, replay and deletion continue', async () => {
  const users = fixtures(6);
  const [existing, ...queuedUsers] = users;
  assert.ok(existing);
  const day = await today(existing);
  const existingArgs = acceptArgs(existing, day);
  assert.equal(outcome(await rpc(env, 'accept_submission', existingArgs)), 'accepted');

  // Operator suspension procedure: revoke the insert grant and take the intake lock in one transaction.
  const suspension = sqlSession(`begin; select pg_advisory_xact_lock(8601001, 1);
    revoke insert on table vr_private.submissions from service_role; select pg_sleep(1.2); commit;`);
  await waitForIntakeLock();
  const sentAt = Date.now();
  let queued: Awaited<ReturnType<typeof rpc>>[];
  let elapsed: number;
  try {
    queued = await Promise.all(queuedUsers.map(id => rpc(env, 'accept_submission', acceptArgs(id, day))));
    elapsed = Date.now() - sentAt;
    await suspension;
  } catch (error) {
    sql('grant insert on table vr_private.submissions to service_role;');
    throw error;
  }
  try {
  assert.deepEqual(queued.map(outcome), Array<string>(5).fill('intake_disabled'), JSON.stringify(queued.map(result => result.body)));
  assert.ok(elapsed >= 150, `requests were queued behind the suspension lock (${String(elapsed)} ms)`);
  for (const id of queuedUsers) assert.equal(rowsFor(id).length, 0);

  // During suspension.
  const dashboard = (await rpc(env, 'get_dashboard', { p_user_id: existing, p_lookup_date: day.date, p_request_id: existingArgs.p_request_id })).body as
    { intakeOpen: boolean; intakeReason: string; lookup: { status: string } };
  assert.deepEqual([dashboard.intakeOpen, dashboard.intakeReason, dashboard.lookup.status], [false, 'intake_disabled', 'completed']);
  assert.equal(outcome(await rpc(env, 'accept_submission', existingArgs)), 'replayed');
  const id = rowsFor(existing)[0]?.[0] ?? '';
  assert.equal(outcome(await rpc(env, 'delete_submission_audio', { p_user_id: existing, p_submission_id: id })), 'deleted');
  } finally {
    sql('grant insert on table vr_private.submissions to service_role;');
  }
  assert.equal(outcome(await rpc(env, 'accept_submission', acceptArgs(queuedUsers[0] ?? '', day))), 'accepted');
});

test('DB09/PR02: audio deletion is owner-only, idempotent, preserves XP and works while intake is closed', async () => {
  const owner = await realUser();
  const stranger = await realUser(); // a different verified account
  const day = await today(owner.userId);
  const requestId = crypto.randomUUID();
  const audio = buildWebm({ count: 200 });
  const accepted = await post(owner.accessToken, day, requestId, audio);
  assert.equal(accepted.status, 201);
  const receipt = accepted.json.receipt as { submissionId: string };
  const del = (token: string, id: string, origin: string | null = server.origin, base = server.origin) =>
    fetch(`${base}/api/submissions/${id}/audio`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}`, ...(origin ? { Origin: origin } : {}) } })
      .then(async response => ({ status: response.status, json: await response.json() as Record<string, unknown> }));

  const foreign = await del(stranger.accessToken, receipt.submissionId);
  const missing = await del(stranger.accessToken, crypto.randomUUID());
  assert.deepEqual([foreign.status, missing.status], [404, 404]);
  assert.deepEqual([(foreign.json.error as { code: string }).code, Object.keys(foreign.json.error as object).sort()],
    [(missing.json.error as { code: string }).code, Object.keys(missing.json.error as object).sort()], 'no disclosure');
  assert.equal((await del(owner.accessToken, receipt.submissionId, null)).status, 403, 'origin required');
  assert.equal((await del(owner.accessToken, 'not-a-uuid')).status, 400);
  assert.equal(rowsFor(owner.userId)[0]?.[3], 'f', 'audio still present after rejected deletions');

  const closed = await startServer(CLOSED_PORT, { SUBMISSIONS_ENABLED: 'false' });
  try {
    const first = await del(owner.accessToken, receipt.submissionId, closed.origin, closed.origin);
    assert.equal(first.status, 200);
    assert.equal(first.json.outcome, 'deleted');
    const again = await del(owner.accessToken, receipt.submissionId, closed.origin, closed.origin);
    assert.deepEqual(again.json, { outcome: 'already_deleted', audioDeletedAt: first.json.audioDeletedAt });
  } finally {
    await closed.stop();
  }
  assert.deepEqual(rowsFor(owner.userId)[0]?.slice(1), ['100', owner.userId, 't', 't'], 'bytes cleared, XP kept');

  const dashboard = await fetch(server.origin + '/api/dashboard', { headers: { Authorization: `Bearer ${owner.accessToken}` } }).then(r => r.json()) as
    { totalXp: number; todayReceipt: { audioDeleted: boolean }; retainedRecordings: unknown[] };
  assert.deepEqual([dashboard.totalXp, dashboard.todayReceipt.audioDeleted, dashboard.retainedRecordings.length], [100, true, 0]);
  const replay = await post(owner.accessToken, day, requestId, audio);
  assert.deepEqual([replay.status, replay.json.outcome], [200, 'replayed'], 'replay after deletion compares metadata');
  for (const payload of [accepted.json, replay.json, dashboard]) {
    assert.doesNotMatch(JSON.stringify(payload), /audio_data|audioData|base64|GkXf/, 'responses never carry media');
  }
});
