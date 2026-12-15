// End-to-end HTTP contract against the production build (`next start`) and the isolated local database.
// Audio is synthetic WebM/Opus silence from tests/fixtures, not a device recording.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { buildWebm, OPUS_20MS } from '../fixtures/webm.ts';
import { createAnonymousUser, createTestUser, deleteUsers, loadLocalEnv, sql, startServer, type LocalEnv, type Server } from './helpers.ts';

const PORT = 3100;
const CLOSED_PORT = 3101;
let env: LocalEnv;
let server: Server;
const users: string[] = [];

before(async () => {
  env = loadLocalEnv();
  server = await startServer(PORT, { SUBMISSIONS_ENABLED: 'true' });
});
after(async () => {
  await server.stop();
  await deleteUsers(env, users);
});

async function newUser(anonymous = false) {
  const user = anonymous ? await createAnonymousUser(env) : await createTestUser(env);
  users.push(user.userId);
  return user;
}

interface Call {
  token?: string | null;
  origin?: string | null;
  headers?: Record<string, string>;
  body?: Uint8Array<ArrayBuffer>;
  method?: string;
}

async function call(path: string, options: Call = {}, base = server.origin) {
  const headers: Record<string, string> = { ...options.headers };
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (options.origin !== null && options.method === 'POST') headers.Origin = options.origin ?? base;
  const response = await fetch(base + path, {
    method: options.method ?? 'GET',
    headers,
    ...(options.body ? { body: options.body } : {})
  });
  const text = await response.text();
  let json: unknown = null;
  try {
    json = JSON.parse(text);
  } catch {
    // non-JSON body
  }
  return { status: response.status, headers: response.headers, json: json as Record<string, unknown> | null, text };
}

function submissionHeaders(today: string, challengeId: number, requestId: string, overrides: Record<string, string> = {}) {
  return {
    'Content-Type': 'audio/webm;codecs=opus',
    'Idempotency-Key': requestId,
    'X-Challenge-Date': today,
    'X-Challenge-Id': String(challengeId),
    'X-Response-Language': 'en',
    'X-Consent-Version': '2026-12-15',
    'X-Consent-Accepted': 'true',
    ...overrides
  };
}

function errorCode(result: { json: Record<string, unknown> | null }): unknown {
  return (result.json?.error as { code?: unknown } | undefined)?.code;
}

async function dashboardFor(token: string) {
  const result = await call('/api/dashboard', { token });
  assert.equal(result.status, 200, result.text);
  return result.json as {
    today: string; challenge: { id: number; prompt: { en: string } }; totalXp: number; currentStreak: number; level: number;
    todayReceipt: Record<string, unknown> | null; consentVersion: string; intake: { open: boolean; reason: string | null };
    languages: string[]; xpAmount: number;
  };
}

test('unauthenticated and malformed credentials are rejected without caching', async () => {
  for (const path of ['/api/dashboard', '/api/submissions/status?date=2026-12-15']) {
    const result = await call(path);
    assert.equal(result.status, 401);
    assert.equal(errorCode(result), 'AUTH_REQUIRED');
    assert.equal(result.headers.get('cache-control'), 'private, no-store');
    assert.match(result.headers.get('x-correlation-id') ?? '', /^[0-9a-f-]{36}$/);
  }
  const forged = await call('/api/dashboard', { token: 'aaa.bbb.ccc' });
  assert.equal(forged.status, 401);
});

test('fresh anonymous account dashboard: zero XP, zero streak, level 1, English only', async () => {
  const user = await newUser(true);
  const dashboard = await dashboardFor(user.accessToken);
  assert.equal(dashboard.totalXp, 0);
  assert.equal(dashboard.currentStreak, 0);
  assert.equal(dashboard.level, 1);
  assert.equal(dashboard.todayReceipt, null);
  assert.equal(dashboard.xpAmount, 100);
  assert.deepEqual(dashboard.intake, { open: true, reason: null });
  assert.deepEqual(dashboard.languages, ['en']);
  const day = Math.round((Date.parse(dashboard.today) - Date.parse('2026-01-01')) / 86_400_000);
  assert.equal(dashboard.challenge.id, ((day % 14) + 14) % 14 + 1, 'catalogue rotation');
});

test('acceptance, replay, competing request, conflict and receipt lookup', async () => {
  const user = await newUser();
  const { today, challenge } = await dashboardFor(user.accessToken);
  const audio = buildWebm({ count: 184 }); // 11,040 ms synthetic
  const requestId = crypto.randomUUID();
  const post = (id: string, body: Uint8Array<ArrayBuffer>, overrides: Record<string, string> = {}) =>
    call('/api/submissions', { method: 'POST', token: user.accessToken, headers: submissionHeaders(today, challenge.id, id, overrides), body });

  // Guards that must reject before any write.
  const noOrigin = await call('/api/submissions', { method: 'POST', origin: null, token: user.accessToken, headers: submissionHeaders(today, challenge.id, requestId), body: audio });
  assert.equal(noOrigin.status, 403);
  assert.equal(errorCode(noOrigin), 'ORIGIN_REJECTED');
  const foreign = await call('/api/submissions', { method: 'POST', origin: 'https://attacker.example', token: user.accessToken, headers: submissionHeaders(today, challenge.id, requestId), body: audio });
  assert.equal(errorCode(foreign), 'ORIGIN_REJECTED');
  assert.equal(errorCode(await post(requestId, audio, { 'X-Consent-Accepted': 'false' })), 'CONSENT_REQUIRED');
  assert.equal((await post(requestId, audio, { 'X-Consent-Version': '2020-01-01' })).status, 403, 'stale consent version');
  assert.equal(errorCode(await post(requestId, audio, { 'Content-Type': 'audio/ogg' })), 'UNSUPPORTED_AUDIO');
  const junk = await post(requestId, new Uint8Array(4_096).fill(7));
  assert.equal(junk.status, 422);
  assert.equal(errorCode(junk), 'INVALID_AUDIO');
  const short = await post(requestId, buildWebm({ packet: OPUS_20MS, packetMs: 20, count: 474 }));
  assert.equal(errorCode(short), 'INVALID_DURATION');
  const tooLarge = await post(requestId, new Uint8Array(524_289));
  assert.equal(tooLarge.status, 413);
  assert.equal(errorCode(tooLarge), 'FILE_TOO_LARGE');
  const yesterday = new Date(Date.parse(today) - 86_400_000).toISOString().slice(0, 10);
  assert.equal(errorCode(await post(requestId, audio, { 'X-Challenge-Date': yesterday })), 'CHALLENGE_EXPIRED');
  assert.equal(errorCode(await post(requestId, audio, { 'X-Challenge-Id': String((challenge.id % 14) + 1) })), 'CHALLENGE_MISMATCH');
  assert.equal(sql(`select count(*) from vr_private.submissions where user_id = '${user.userId}'`)[0]?.[0], '0', 'no writes from rejected requests');

  // Acceptance.
  const accepted = await post(requestId, audio);
  assert.equal(accepted.status, 201, accepted.text);
  const body = accepted.json as { outcome: string; requestMatch: boolean; receipt: Record<string, unknown> };
  assert.equal(body.outcome, 'accepted');
  assert.equal(body.requestMatch, true);
  assert.equal(body.receipt.xpAmount, 100);
  assert.equal(body.receipt.challengeDate, today);
  assert.equal(body.receipt.challengeId, challenge.id);
  assert.equal(body.receipt.durationMs, 11_040);
  assert.equal(body.receipt.languageCode, 'en');
  assert.equal(body.receipt.audioDeleted, false);
  assert.equal(accepted.headers.get('cache-control'), 'private, no-store');

  // Identical replay returns the identical receipt.
  const replay = await post(requestId, audio);
  assert.equal(replay.status, 200);
  assert.deepEqual(replay.json, { ...body, outcome: 'replayed' });

  // Same UUID with different bytes conflicts; a new UUID the same day learns the winner without new XP.
  const conflict = await post(requestId, buildWebm({ count: 185 }));
  assert.equal(conflict.status, 409);
  assert.equal(errorCode(conflict), 'REQUEST_CONFLICT');
  const competing = await post(crypto.randomUUID(), buildWebm({ count: 200 }));
  assert.equal(competing.status, 200);
  assert.deepEqual(competing.json, { outcome: 'already_completed', requestMatch: false, receipt: body.receipt });

  // Status lookup.
  const matched = await call(`/api/submissions/status?date=${today}&requestId=${requestId}`, { token: user.accessToken });
  assert.deepEqual(matched.json, { status: 'completed', requestMatch: true, receipt: body.receipt });
  const other = await call(`/api/submissions/status?date=${today}&requestId=${crypto.randomUUID()}`, { token: user.accessToken });
  assert.deepEqual(other.json, { status: 'completed', requestMatch: false, receipt: body.receipt });
  const anyRequest = await call(`/api/submissions/status?date=${today}`, { token: user.accessToken });
  assert.deepEqual(anyRequest.json, { status: 'completed', requestMatch: null, receipt: body.receipt });
  const tomorrow = new Date(Date.parse(today) + 86_400_000).toISOString().slice(0, 10);
  assert.equal((await call(`/api/submissions/status?date=${tomorrow}`, { token: user.accessToken })).status, 400);
  assert.deepEqual((await call(`/api/submissions/status?date=${yesterday}&requestId=${crypto.randomUUID()}`, { token: user.accessToken })).json, { status: 'expired' });

  // Refreshed totals.
  const after = await dashboardFor(user.accessToken);
  assert.equal(after.totalXp, 100);
  assert.equal(after.currentStreak, 1);
  assert.equal(after.level, 1);
  assert.deepEqual(after.todayReceipt, body.receipt);

  // Exactly one private row holding exactly the submitted bytes.
  const rows = sql(`select xp_amount, byte_count, encode(sha256(audio_data), 'hex'), request_id, mime_type
    from vr_private.submissions where user_id = '${user.userId}'`);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0], ['100', String(audio.byteLength), createHash('sha256').update(audio).digest('hex'), requestId, 'audio/webm']);

  // Another account sees none of it.
  const stranger = await newUser();
  const strangerStatus = await call(`/api/submissions/status?date=${today}&requestId=${requestId}`, { token: stranger.accessToken });
  assert.deepEqual(strangerStatus.json, { status: 'open' });
  assert.equal((await dashboardFor(stranger.accessToken)).totalXp, 0);
});

test('closed intake rejects new submissions but keeps reads available', async () => {
  const closed = await startServer(CLOSED_PORT, { SUBMISSIONS_ENABLED: 'false' });
  try {
    const user = await newUser();
    const dashboard = await call('/api/dashboard', { token: user.accessToken }, closed.origin);
    assert.equal(dashboard.status, 200);
    assert.deepEqual((dashboard.json as { intake: unknown }).intake, { open: false, reason: 'intake_disabled' });
    const { today, challenge } = dashboard.json as { today: string; challenge: { id: number } };
    const result = await call('/api/submissions', {
      method: 'POST', token: user.accessToken, body: buildWebm({ count: 184 }),
      headers: submissionHeaders(today, challenge.id, crypto.randomUUID())
    }, closed.origin);
    assert.equal(result.status, 503);
    assert.equal(errorCode(result), 'INTAKE_DISABLED');
    assert.equal((result.json?.error as { retryable: boolean }).retryable, true);
    assert.equal(sql(`select count(*) from vr_private.submissions where user_id = '${user.userId}'`)[0]?.[0], '0');
  } finally {
    await closed.stop();
  }
});

test('server logs carry no tokens, keys or audio', () => {
  const log = server.output();
  assert.doesNotMatch(log, /eyJ[A-Za-z0-9_-]{10,}/, 'no JWTs');
  assert.doesNotMatch(log, /sb_secret_|sb_publishable_/, 'no keys');
  assert.doesNotMatch(log, /GkXfo|base64/i, 'no media bytes');
  assert.match(log, /"operation":"submission","outcome":"submission_accepted","status":201/);
});
