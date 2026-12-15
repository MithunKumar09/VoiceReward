// Integration helpers for the isolated local stack. They refuse to run against anything but loopback.
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createClient } from '@supabase/supabase-js';

export const DUMMY_CAPTCHA_TOKEN = 'XXXX.DUMMY.TOKEN.XXXX'; // accepted only by Cloudflare's test secret
export const DB_CONTAINER = 'supabase_db_voicereward-local';

export interface LocalEnv {
  supabaseUrl: string;
  publishableKey: string;
  secretKey: string;
}

export function loadLocalEnv(): LocalEnv {
  const values = new Map<string, string>();
  for (const line of readFileSync('.env.local', 'utf8').split(/\r?\n/)) {
    const match = /^([A-Z_]+)=(.*)$/.exec(line);
    if (match?.[1] && match[2] !== undefined) values.set(match[1], match[2]);
  }
  const supabaseUrl = values.get('NEXT_PUBLIC_SUPABASE_URL') ?? '';
  const publishableKey = values.get('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY') ?? '';
  const secretKey = values.get('SUPABASE_SECRET_KEY') ?? '';
  if (new URL(supabaseUrl).hostname !== '127.0.0.1') throw new Error('Integration tests run only against the local stack');
  if (!publishableKey || !secretKey) throw new Error('.env.local is incomplete');
  return { supabaseUrl, publishableKey, secretKey };
}

/** Creates a real anonymous user through Supabase Auth with the Turnstile test token. */
export async function createAnonymousUser(env: LocalEnv): Promise<{ userId: string; accessToken: string }> {
  const client = createClient(env.supabaseUrl, env.publishableKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await client.auth.signInAnonymously({ options: { captchaToken: DUMMY_CAPTCHA_TOKEN } });
  if (error || !data.session || !data.user) throw new Error('Anonymous sign-in failed: ' + (error?.message ?? 'no session'));
  return { userId: data.user.id, accessToken: data.session.access_token };
}

/**
 * Creates a confirmed password user through the Auth admin API and signs in with the Turnstile test token.
 * Used where anonymity is irrelevant, so suites stay within the provider-default anonymous sign-up limit.
 */
export async function createTestUser(env: LocalEnv): Promise<{ userId: string; accessToken: string }> {
  const admin = createClient(env.supabaseUrl, env.secretKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const email = `vr-test-${crypto.randomUUID()}@example.com`;
  const password = crypto.randomUUID() + crypto.randomUUID();
  const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (created.error) throw new Error('Test user creation failed: ' + created.error.message);
  const client = createClient(env.supabaseUrl, env.publishableKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await client.auth.signInWithPassword({ email, password, options: { captchaToken: DUMMY_CAPTCHA_TOKEN } });
  // supabase-js types a successful password sign-in as always carrying a session.
  if (error) throw new Error('Test user sign-in failed: ' + error.message);
  return { userId: data.user.id, accessToken: data.session.access_token };
}

export async function deleteUsers(env: LocalEnv, userIds: readonly string[]): Promise<void> {
  const admin = createClient(env.supabaseUrl, env.secretKey, { auth: { persistSession: false, autoRefreshToken: false } });
  for (const id of userIds) {
    const { error } = await admin.auth.admin.deleteUser(id);
    if (error) throw new Error('Cleanup failed for a test user: ' + error.message);
  }
}

/** Runs read-only SQL in the local database container and returns tab-separated rows. */
export function sql(query: string): string[][] {
  const output = execFileSync('docker', ['exec', '-i', DB_CONTAINER, 'psql', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-AtF', '\t'], { input: query, encoding: 'utf8' });
  return output.split('\n').filter(Boolean).map(line => line.split('\t'));
}

export interface Server {
  origin: string;
  output: () => string;
  stop: () => Promise<void>;
}

/** Starts the production build with `next start` on a loopback port. */
export async function startServer(port: number, env: Record<string, string>): Promise<Server> {
  const origin = `http://127.0.0.1:${String(port)}`;
  const child: ChildProcess = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '--hostname', '127.0.0.1', '--port', String(port)], {
    env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1', APP_ORIGIN: origin, ...env },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let log = '';
  child.stdout?.on('data', (chunk: Buffer) => { log += chunk.toString(); });
  child.stderr?.on('data', (chunk: Buffer) => { log += chunk.toString(); });
  const exited = new Promise<void>(resolve => { child.once('exit', () => { resolve(); }); });
  const deadline = Date.now() + 30_000;
  for (;;) {
    if (child.exitCode !== null) throw new Error('next start exited early:\n' + log);
    try {
      const response = await fetch(origin + '/api/dashboard');
      if (response.status === 401) break;
    } catch {
      // not listening yet
    }
    if (Date.now() > deadline) {
      child.kill();
      throw new Error('next start did not become ready:\n' + log);
    }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  return {
    origin,
    output: () => log,
    stop: async () => {
      if (child.exitCode === null) child.kill();
      await exited;
    }
  };
}

// ---------- database-level fixtures (no Auth API, no rate limits) ----------

/** Calls a vr_api RPC with the server secret key, exactly as the trusted server does. */
export async function rpc(env: LocalEnv, fn: string, args: Record<string, unknown>): Promise<{ status: number; body: unknown }> {
  const response = await fetch(`${env.supabaseUrl}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: { apikey: env.secretKey, 'Content-Type': 'application/json', 'Content-Profile': 'vr_api', 'Accept-Profile': 'vr_api' },
    body: JSON.stringify(args)
  });
  const text = await response.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    // keep text
  }
  return { status: response.status, body };
}

/** Inserts anonymous auth.users rows directly. Returns their IDs. Delete them with removeFixtureUsers. */
export function insertFixtureUsers(count: number): string[] {
  const ids = Array.from({ length: count }, () => crypto.randomUUID());
  sql(`insert into auth.users (id, aud, role, is_anonymous) values ${ids.map(id => `('${id}', 'authenticated', 'authenticated', true)`).join(', ')};`);
  return ids;
}

export function removeFixtureUsers(ids: readonly string[]): void {
  if (ids.length) sql(`delete from auth.users where id in (${ids.map(id => `'${id}'`).join(', ')});`);
}

/** Adds `count` retained historical rows (yesterday backwards) for one fixture user. */
export function insertHistory(userId: string, count: number): void {
  if (count <= 0) return;
  sql(`insert into vr_private.submissions (user_id, challenge_date, challenge_id, request_id, language_code, xp_amount,
       duration_ms, mime_type, byte_count, audio_data, consent_version, accepted_at)
     select '${userId}', d, (((d - date '2026-01-01') % 14 + 14) % 14 + 1)::smallint, gen_random_uuid(), 'en', 100,
       12000, 'audio/webm', 4, '\\x01020304'::bytea, '2026-12-15', (d::timestamp + interval '12 hours') at time zone 'Asia/Kolkata'
     from (select (pg_catalog.clock_timestamp() at time zone 'Asia/Kolkata')::date - g as d
           from generate_series(1, ${String(count)}) g) days;`);
}

export function retainedCount(): number {
  return Number(sql('select count(*) from vr_private.submissions where audio_deleted_at is null')[0]?.[0]);
}

/** Runs a psql script in its own session without waiting. Resolves with its output when the session ends. */
export function sqlSession(script: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn('docker', ['exec', '-i', DB_CONTAINER, 'psql', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-At'], { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (chunk: Buffer) => { out += chunk.toString(); });
    child.stderr.on('data', (chunk: Buffer) => { out += chunk.toString(); });
    child.once('exit', code => { if (code === 0) resolve(out); else reject(new Error('psql session failed: ' + out)); });
    child.stdin.end(script);
  });
}

/** Waits until the acceptance advisory lock (8601001, 1) is held by some session. */
export async function waitForIntakeLock(timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const held = sql(`select count(*) from pg_locks where locktype = 'advisory' and classid = 8601001 and objid = 1 and granted`)[0]?.[0];
    if (held === '1') return;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error('The intake lock was never taken');
}
