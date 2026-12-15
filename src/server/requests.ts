import 'server-only';
import {
  RECORDING_LIMITS,
  SUBMISSION_HEADERS,
  isEnabledLanguage,
  isIsoDate,
  isUuid,
  type ErrorCode,
  type LanguageCode
} from '../lib/contracts.ts';

export interface SubmissionHeaders {
  requestId: string;
  challengeDate: string;
  challengeId: number;
  languageCode: LanguageCode;
  consentVersion: string;
}

export type Parsed<T> = { ok: true; value: T } | { ok: false; status: number; code: ErrorCode };

const invalid = { ok: false, status: 400, code: 'INVALID_REQUEST' } as const;

/** Accepts `audio/webm` with an optional `codecs=opus` parameter, case-insensitively. Nothing else. */
export function isSupportedAudioType(value: string | null): boolean {
  if (value === null) return false;
  const [type, ...parameters] = value.split(';').map(part => part.trim().toLowerCase());
  if (type !== 'audio/webm') return false;
  return parameters.every(parameter => {
    const [name, raw] = parameter.split('=', 2).map(part => part.trim());
    return name === 'codecs' && raw !== undefined && raw.replace(/^"(.*)"$/, '$1') === 'opus';
  });
}

/**
 * Validates the submission headers. Ownership, XP, timestamps, duration and storage location are never
 * taken from the client.
 */
export function parseSubmissionHeaders(headers: Headers): Parsed<SubmissionHeaders> {
  const requestId = headers.get(SUBMISSION_HEADERS.idempotencyKey);
  const challengeDate = headers.get(SUBMISSION_HEADERS.challengeDate);
  const challengeId = headers.get(SUBMISSION_HEADERS.challengeId);
  const languageCode = headers.get(SUBMISSION_HEADERS.responseLanguage);
  const consentVersion = headers.get(SUBMISSION_HEADERS.consentVersion);
  const consentAccepted = headers.get(SUBMISSION_HEADERS.consentAccepted);

  if (!isUuid(requestId) || !isIsoDate(challengeDate)) return invalid;
  if (challengeId === null || !/^(?:[1-9]|1[0-4])$/.test(challengeId)) return invalid;
  if (!isEnabledLanguage(languageCode)) return invalid;
  if (consentAccepted !== 'true' || consentVersion === null || consentVersion.trim() === ''
      || consentVersion !== consentVersion.trim() || consentVersion.length > 64) {
    return { ok: false, status: 403, code: 'CONSENT_REQUIRED' };
  }
  const encoding = headers.get('content-encoding');
  if (!isSupportedAudioType(headers.get('content-type')) || (encoding !== null && encoding.trim().toLowerCase() !== 'identity')) {
    return { ok: false, status: 415, code: 'UNSUPPORTED_AUDIO' };
  }
  const declared = headers.get('content-length');
  if (declared !== null && /^\d+$/.test(declared) && Number(declared) > RECORDING_LIMITS.maxBytes) {
    return { ok: false, status: 413, code: 'FILE_TOO_LARGE' };
  }
  return {
    ok: true,
    value: { requestId: requestId.toLowerCase(), challengeDate, challengeId: Number(challengeId), languageCode, consentVersion }
  };
}

export interface StatusQuery {
  date: string;
  requestId: string | null;
}

export function parseStatusQuery(url: URL): Parsed<StatusQuery> {
  const dates = url.searchParams.getAll('date');
  const requestIds = url.searchParams.getAll('requestId');
  const date = dates[0];
  if (dates.length !== 1 || !isIsoDate(date) || requestIds.length > 1) return invalid;
  const requestId = requestIds[0] ?? null;
  if (requestId !== null && !isUuid(requestId)) return invalid;
  return { ok: true, value: { date, requestId: requestId?.toLowerCase() ?? null } };
}
