// Ordinary browser roles (anon with the publishable key, authenticated with a real anonymous session) cannot
// reach the private schema or the restricted RPCs through PostgREST. The secret key is the positive control.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createAnonymousUser, deleteUsers, loadLocalEnv, type LocalEnv } from './helpers.ts';

let env: LocalEnv;
let user: { userId: string; accessToken: string };

before(async () => {
  env = loadLocalEnv();
  user = await createAnonymousUser(env);
});
after(async () => {
  await deleteUsers(env, [user.userId]);
});

async function rest(path: string, key: string, bearer: string | null, init: { method?: string; profile?: string; body?: unknown } = {}) {
  const headers: Record<string, string> = { apikey: key, 'Content-Type': 'application/json' };
  if (bearer) headers.Authorization = `Bearer ${bearer}`;
  if (init.profile) {
    headers['Accept-Profile'] = init.profile;
    headers['Content-Profile'] = init.profile;
  }
  const response = await fetch(`${env.supabaseUrl}/rest/v1/${path}`, {
    method: init.method ?? 'GET',
    headers,
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) })
  });
  const text = await response.text();
  return { status: response.status, body: text };
}

const today = new Date().toISOString().slice(0, 10);
const rpcCalls = (userId: string) => [
  { fn: 'get_dashboard', args: { p_user_id: userId, p_lookup_date: null, p_request_id: null } },
  {
    fn: 'accept_submission',
    args: {
      p_user_id: userId, p_request_id: crypto.randomUUID(), p_expected_date: today, p_challenge_id: 1,
      p_language_code: 'en', p_consent_version: '2026-12-15', p_duration_ms: 12_000, p_audio_base64: 'AAAA'
    }
  },
  { fn: 'delete_submission_audio', args: { p_user_id: userId, p_submission_id: crypto.randomUUID() } }
];

test('anon and authenticated roles cannot execute any vr_api RPC', async () => {
  for (const [label, bearer] of [['anon', null], ['authenticated', 'user']] as const) {
    for (const call of rpcCalls(user.userId)) {
      const result = await rest(`rpc/${call.fn}`, env.publishableKey, bearer === 'user' ? user.accessToken : null,
        { method: 'POST', profile: 'vr_api', body: call.args });
      assert.ok([401, 403].includes(result.status), `${label} ${call.fn}: HTTP ${String(result.status)} ${result.body.slice(0, 160)}`);
      assert.match(result.body, /permission denied|42501/, `${label} ${call.fn} must be a privilege denial`);
    }
  }
});

test('private and default schemas are not exposed', async () => {
  for (const profile of ['vr_private', 'public', 'auth']) {
    const result = await rest('submissions?select=id', env.publishableKey, user.accessToken, { profile });
    assert.equal(result.status, 406, `${profile}: ${result.body.slice(0, 160)}`);
    assert.match(result.body, /PGRST106/);
  }
  // Without a profile header the only exposed schema is vr_api, which has no tables.
  const tables = await rest('submissions?select=id', env.publishableKey, user.accessToken);
  assert.equal(tables.status, 404, tables.body.slice(0, 160));
  const challenges = await rest('challenges?select=id', env.publishableKey, user.accessToken);
  assert.equal(challenges.status, 404, challenges.body.slice(0, 160));
});

test('positive control: the server secret key can read the dashboard RPC', async () => {
  const result = await rest('rpc/get_dashboard', env.secretKey, null,
    { method: 'POST', profile: 'vr_api', body: { p_user_id: user.userId, p_lookup_date: null, p_request_id: null } });
  assert.equal(result.status, 200, result.body.slice(0, 160));
  const body = JSON.parse(result.body) as { totalXp: number; xpAmount: number };
  assert.equal(body.totalXp, 0);
  assert.equal(body.xpAmount, 100);
});
