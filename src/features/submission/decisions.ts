// Pure submission decision rules (plan section 11), kept free of React and storage so they can be unit tested.
import type { ApiResult } from '../../lib/api.ts';
import type { ErrorCode, SubmissionResponse } from '../../lib/contracts.ts';
import type { Draft, SubmissionIntent } from '../../lib/drafts.ts';

export type UploadFailure =
  | { kind: 'definitive'; code: ErrorCode; reference?: string }
  | { kind: 'ambiguous'; reference?: string }
  | { kind: 'auth' }
  | { kind: 'aborted' };

/**
 * Classifies a failed upload. A browser abort, timeout, disconnect, malformed reply, temporary 5xx or request
 * conflict cannot prove that nothing was written. Only explicit rejections are definitive.
 */
export function classifyUploadFailure(result: Exclude<ApiResult<SubmissionResponse>, { ok: true }>): UploadFailure {
  if (result.kind === 'aborted') return { kind: 'aborted' };
  if (result.kind === 'auth') return { kind: 'auth' };
  if (result.kind !== 'http' || result.error === null) return { kind: 'ambiguous' };
  const { code, correlationId } = result.error;
  const explicitNoWrite = code === 'INTAKE_DISABLED' || code === 'CAPACITY_REACHED';
  if (code === 'TEMPORARY_FAILURE' || code === 'REQUEST_CONFLICT' || (result.status >= 500 && !explicitNoWrite)) {
    return { kind: 'ambiguous', reference: correlationId };
  }
  return { kind: 'definitive', code, reference: correlationId };
}

/** A definitive rejection may reopen review only when no earlier attempt of this intent is unresolved. */
export function mayReopenReview(failure: UploadFailure, intent: SubmissionIntent): boolean {
  return failure.kind === 'definitive' && !intent.uncertain;
}

/**
 * Explicit retry after an open status: identical UUID and bytes, and only under the consent version the intent
 * was committed with. A changed notice permits status checks only.
 */
export function mayResend(intent: SubmissionIntent, draft: Draft | null, currentConsentVersion: string): draft is Draft {
  return draft !== null && draft.requestId === intent.requestId && draft.date === intent.date
    && draft.consentVersion === intent.consentVersion && intent.consentVersion === currentConsentVersion;
}
