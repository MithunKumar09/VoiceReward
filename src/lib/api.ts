import {
  SUBMISSION_HEADERS,
  parseApiError,
  parseDashboard,
  parseDeletionResponse,
  parseStatusResponse,
  parseSubmissionResponse,
  type ApiErrorBody,
  type Dashboard,
  type DeletionResponse,
  type StatusResponse,
  type SubmissionResponse
} from './contracts.ts';
import { getAccessToken, refreshForUser } from './auth.ts';
import type { Draft } from './drafts.ts';

export type ApiFailure =
  | { kind: 'http'; status: number; error: ApiErrorBody['error'] | null }
  | { kind: 'network' }
  | { kind: 'timeout' }
  | { kind: 'aborted' }
  | { kind: 'auth' }
  | { kind: 'contract' };

export type ApiResult<T> = { ok: true; status: number; data: T } | ({ ok: false } & ApiFailure);

const DASHBOARD_TIMEOUT_MS = 15_000;
const STATUS_TIMEOUT_MS = 15_000;
const UPLOAD_TIMEOUT_MS = 45_000;

async function send(
  path: string,
  init: RequestInit,
  options: { userId: string; timeoutMs: number; signal: AbortSignal }
): Promise<{ ok: true; response: Response } | ({ ok: false } & ApiFailure)> {
  // Authentication is refreshed at most once per operation, and the identity must not change.
  for (let attempt = 0; attempt < 2; attempt++) {
    const token = await getAccessToken();
    if (!token) return { ok: false, kind: 'auth' };
    const deadline = AbortSignal.timeout(options.timeoutMs);
    let response: Response;
    try {
      response = await fetch(path, {
        ...init,
        cache: 'no-store',
        credentials: 'same-origin',
        headers: { ...(init.headers as Record<string, string> | undefined), Authorization: `Bearer ${token}` },
        signal: AbortSignal.any([options.signal, deadline])
      });
    } catch {
      if (options.signal.aborted) return { ok: false, kind: 'aborted' };
      return deadline.aborted ? { ok: false, kind: 'timeout' } : { ok: false, kind: 'network' };
    }
    if (response.status === 401 && attempt === 0) {
      if (await refreshForUser(options.userId)) continue;
      return { ok: false, kind: 'auth' };
    }
    return { ok: true, response };
  }
  return { ok: false, kind: 'auth' };
}

async function readJson<T>(response: Response, parse: (value: unknown) => T): Promise<ApiResult<T>> {
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return response.ok ? { ok: false, kind: 'contract' } : { ok: false, kind: 'http', status: response.status, error: null };
  }
  if (!response.ok) return { ok: false, kind: 'http', status: response.status, error: parseApiError(body) };
  try {
    return { ok: true, status: response.status, data: parse(body) };
  } catch {
    return { ok: false, kind: 'contract' };
  }
}

export async function fetchDashboard(userId: string, signal: AbortSignal): Promise<ApiResult<Dashboard>> {
  const sent = await send('/api/dashboard', { method: 'GET' }, { userId, timeoutMs: DASHBOARD_TIMEOUT_MS, signal });
  return sent.ok ? readJson(sent.response, parseDashboard) : sent;
}

export async function fetchStatus(
  userId: string,
  date: string,
  requestId: string,
  signal: AbortSignal
): Promise<ApiResult<StatusResponse>> {
  const query = new URLSearchParams({ date, requestId });
  const sent = await send(`/api/submissions/status?${query.toString()}`, { method: 'GET' },
    { userId, timeoutMs: STATUS_TIMEOUT_MS, signal });
  return sent.ok ? readJson(sent.response, parseStatusResponse) : sent;
}

/** Sends the unchanged committed draft. The intent must already be durable. */
export async function postSubmission(
  userId: string,
  draft: Draft,
  consentVersion: string,
  signal: AbortSignal
): Promise<ApiResult<SubmissionResponse>> {
  const sent = await send('/api/submissions', {
    method: 'POST',
    body: draft.blob,
    headers: {
      'Content-Type': draft.mimeType,
      [SUBMISSION_HEADERS.idempotencyKey]: draft.requestId,
      [SUBMISSION_HEADERS.challengeDate]: draft.date,
      [SUBMISSION_HEADERS.challengeId]: String(draft.challengeId),
      [SUBMISSION_HEADERS.responseLanguage]: draft.languageCode,
      [SUBMISSION_HEADERS.consentVersion]: consentVersion,
      [SUBMISSION_HEADERS.consentAccepted]: 'true'
    }
  }, { userId, timeoutMs: UPLOAD_TIMEOUT_MS, signal });
  return sent.ok ? readJson(sent.response, parseSubmissionResponse) : sent;
}

/** Logical deletion of one accepted recording's audio. XP and completion are preserved. Idempotent. */
export async function deleteAudio(userId: string, submissionId: string, signal: AbortSignal): Promise<ApiResult<DeletionResponse>> {
  const sent = await send(`/api/submissions/${encodeURIComponent(submissionId)}/audio`, { method: 'DELETE' },
    { userId, timeoutMs: STATUS_TIMEOUT_MS, signal });
  return sent.ok ? readJson(sent.response, parseDeletionResponse) : sent;
}
