import { RECORDING_LIMITS, parseSubmissionResponse, type ErrorCode, type SubmissionResponse } from '../../../lib/contracts.ts';
import { inspectRecording } from '../../../server/audio.ts';
import { rpcAcceptSubmission } from '../../../server/database.ts';
import { jsonResponse, readBoundedBody } from '../../../server/http.ts';
import { parseSubmissionHeaders } from '../../../server/requests.ts';
import { beginRoute, rpcFailure } from '../../../server/route.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const REJECTIONS = new Map<unknown, { status: number; code: ErrorCode; retryable: boolean }>([
  ['request_conflict', { status: 409, code: 'REQUEST_CONFLICT', retryable: false }],
  ['challenge_expired', { status: 409, code: 'CHALLENGE_EXPIRED', retryable: false }],
  ['challenge_mismatch', { status: 409, code: 'CHALLENGE_MISMATCH', retryable: false }],
  ['consent_required', { status: 403, code: 'CONSENT_REQUIRED', retryable: false }],
  ['invalid_audio', { status: 422, code: 'INVALID_AUDIO', retryable: false }],
  ['capacity_reached', { status: 503, code: 'CAPACITY_REACHED', retryable: true }],
  ['intake_disabled', { status: 503, code: 'INTAKE_DISABLED', retryable: true }]
]);

/**
 * Accepts one raw WebM/Opus recording. Order: origin, identity, headers, intake switch, bounded body,
 * media inspection, then the atomic database acceptance. Success is reported only after commit.
 */
export async function POST(request: Request): Promise<Response> {
  const begun = await beginRoute(request, 'submission', { mutation: true });
  if (!begun.ok) return begun.response;
  const { context } = begun;

  const headers = parseSubmissionHeaders(request.headers);
  if (!headers.ok) return context.fail(headers.status, headers.code, 'submission_invalid_headers');
  // Known closure: avoid reading and parsing media. Clients resolve earlier attempts through status.
  if (!context.config.submissionsEnabled) {
    return context.fail(503, 'INTAKE_DISABLED', 'submission_intake_disabled', { retryable: true });
  }

  const body = await readBoundedBody(request, RECORDING_LIMITS.maxBytes);
  if (!body.ok) {
    if (body.reason === 'too_large') return context.fail(413, 'FILE_TOO_LARGE', 'submission_too_large');
    if (body.reason === 'invalid_length') return context.fail(400, 'INVALID_REQUEST', 'submission_invalid_length');
    return context.fail(422, 'INVALID_AUDIO', 'submission_empty');
  }
  const bytes = body.bytes.byteLength;

  const inspection = await inspectRecording(body.bytes);
  if (!inspection.ok) {
    const code: ErrorCode = inspection.reason === 'duration' ? 'INVALID_DURATION' : 'INVALID_AUDIO';
    return context.fail(422, code, 'submission_validation_failed', { bytes, detail: inspection.reason });
  }

  let raw: unknown;
  try {
    raw = await rpcAcceptSubmission(context.config, {
      userId: context.userId,
      requestId: headers.value.requestId,
      expectedDate: headers.value.challengeDate,
      challengeId: headers.value.challengeId,
      languageCode: headers.value.languageCode,
      consentVersion: headers.value.consentVersion,
      durationMs: inspection.durationMs,
      audio: body.bytes
    });
  } catch (error) {
    return rpcFailure(context, error, 'submission');
  }

  const outcome = typeof raw === 'object' && raw !== null ? (raw as { outcome?: unknown }).outcome : undefined;
  const rejection = REJECTIONS.get(outcome);
  if (rejection) {
    return context.fail(rejection.status, rejection.code, 'submission_' + String(outcome),
      { retryable: rejection.retryable, bytes });
  }
  let result: SubmissionResponse;
  try {
    result = parseSubmissionResponse(raw);
  } catch {
    return context.fail(503, 'TEMPORARY_FAILURE', 'submission_contract_error', { retryable: true, bytes });
  }
  const status = result.outcome === 'accepted' ? 201 : 200;
  return context.done(jsonResponse(status, result, context.correlationId), 'submission_' + result.outcome, bytes);
}
