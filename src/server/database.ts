import 'server-only';
import { createClient } from '@supabase/supabase-js';
import type { ServerConfig } from './env.ts';
import { boundedFetch } from './fetch.ts';

// The privileged client is used only for the three vr_api RPCs, always with a backend-verified user UUID.
// It never carries a browser token: sessions are not persisted and no Authorization override is set.
function createPrivileged(config: ServerConfig) {
  return createClient(config.supabaseUrl, config.secretKey, {
    db: { schema: 'vr_api' },
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: boundedFetch(15_000) }
  });
}

let privileged: ReturnType<typeof createPrivileged> | undefined;

function getPrivileged(config: ServerConfig): ReturnType<typeof createPrivileged> {
  privileged ??= createPrivileged(config);
  return privileged;
}

export class RpcError extends Error {
  readonly sqlState: string | null;
  constructor(sqlState: string | null) {
    super('RPC failed' + (sqlState ? ' with SQLSTATE ' + sqlState : ''));
    this.name = 'RpcError';
    this.sqlState = sqlState;
  }
  /** Lock wait or statement timeout: the operation did not commit and may be retried. */
  get retryable(): boolean {
    return this.sqlState === '55P03' || this.sqlState === '57014';
  }
}

async function call(config: ServerConfig, fn: string, args: Record<string, unknown>): Promise<unknown> {
  let result: { data: unknown; error: { code?: string } | null };
  try {
    result = await getPrivileged(config).rpc(fn, args);
  } catch {
    throw new RpcError(null);
  }
  if (result.error) throw new RpcError(result.error.code ?? null);
  return result.data;
}

export function rpcGetDashboard(
  config: ServerConfig,
  userId: string,
  lookupDate: string | null,
  requestId: string | null
): Promise<unknown> {
  return call(config, 'get_dashboard', { p_user_id: userId, p_lookup_date: lookupDate, p_request_id: requestId });
}

export interface AcceptParams {
  userId: string;
  requestId: string;
  expectedDate: string;
  challengeId: number;
  languageCode: string;
  consentVersion: string;
  durationMs: number;
  audio: Uint8Array;
}

export function rpcAcceptSubmission(config: ServerConfig, params: AcceptParams): Promise<unknown> {
  // Internal JSON transport only. 524,288 bytes encode to 699,052 characters. The RPC re-checks both bounds.
  return call(config, 'accept_submission', {
    p_user_id: params.userId,
    p_request_id: params.requestId,
    p_expected_date: params.expectedDate,
    p_challenge_id: params.challengeId,
    p_language_code: params.languageCode,
    p_consent_version: params.consentVersion,
    p_duration_ms: params.durationMs,
    p_audio_base64: Buffer.from(params.audio.buffer, params.audio.byteOffset, params.audio.byteLength).toString('base64')
  });
}

/** Logical deletion scoped to the verified owner. Missing and other-account rows are indistinguishable. */
export function rpcDeleteSubmissionAudio(config: ServerConfig, userId: string, submissionId: string): Promise<unknown> {
  return call(config, 'delete_submission_audio', { p_user_id: userId, p_submission_id: submissionId });
}
