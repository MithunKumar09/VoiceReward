import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyUploadFailure, mayReopenReview, mayResend } from '../../src/features/submission/decisions.ts';
import type { Draft, SubmissionIntent } from '../../src/lib/drafts.ts';
import { formatCalendarDate, formatClock, formatIstInstant, formatRemaining } from '../../src/lib/format.ts';

const http = (status: number, code: string | null) => ({
  ok: false as const, kind: 'http' as const, status,
  error: code === null ? null : { code: code as 'INVALID_AUDIO', retryable: false, correlationId: 'c0rr' }
});

test('only explicit rejections are definitive; everything else may have committed', () => {
  assert.deepEqual(classifyUploadFailure({ ok: false, kind: 'timeout' }), { kind: 'ambiguous' });
  assert.deepEqual(classifyUploadFailure({ ok: false, kind: 'network' }), { kind: 'ambiguous' });
  assert.deepEqual(classifyUploadFailure({ ok: false, kind: 'contract' }), { kind: 'ambiguous' });
  assert.deepEqual(classifyUploadFailure({ ok: false, kind: 'aborted' }), { kind: 'aborted' });
  assert.deepEqual(classifyUploadFailure({ ok: false, kind: 'auth' }), { kind: 'auth' });
  assert.equal(classifyUploadFailure(http(502, null)).kind, 'ambiguous', 'proxy error without a body');
  assert.equal(classifyUploadFailure(http(503, 'TEMPORARY_FAILURE')).kind, 'ambiguous');
  assert.equal(classifyUploadFailure(http(409, 'REQUEST_CONFLICT')).kind, 'ambiguous', 'an earlier attempt may have won');
  for (const [status, code] of [[503, 'INTAKE_DISABLED'], [503, 'CAPACITY_REACHED'], [422, 'INVALID_AUDIO'], [409, 'CHALLENGE_EXPIRED'], [403, 'CONSENT_REQUIRED'], [413, 'FILE_TOO_LARGE']] as const) {
    assert.deepEqual(classifyUploadFailure(http(status, code)), { kind: 'definitive', code, reference: 'c0rr' }, code);
  }
});

const intent = (overrides: Partial<SubmissionIntent> = {}): SubmissionIntent => ({
  owner: 'o', date: '2026-12-15', requestId: '6f1c2a4e-8b7d-4c3a-9e2f-1a2b3c4d5e6f', consentVersion: '2026-12-15',
  uncertain: false, intendedAt: '2026-12-15T04:00:00Z', ...overrides
});
const draft = (overrides: Partial<Draft> = {}): Draft => ({
  schemaVersion: 1, owner: 'o', date: '2026-12-15', challengeId: 14, requestId: '6f1c2a4e-8b7d-4c3a-9e2f-1a2b3c4d5e6f',
  languageCode: 'en', blob: new Blob([new Uint8Array(4)]), mimeType: 'audio/webm', byteCount: 4, recordedMs: 12_000,
  consentVersion: '2026-12-15', createdAt: '2026-12-15T04:00:00Z', ...overrides
});

test('a definitive rejection reopens review only before any uncertainty (RC02, RC06)', () => {
  const definitive = classifyUploadFailure(http(503, 'CAPACITY_REACHED'));
  assert.equal(mayReopenReview(definitive, intent()), true);
  assert.equal(mayReopenReview(definitive, intent({ uncertain: true })), false);
  assert.equal(mayReopenReview(classifyUploadFailure({ ok: false, kind: 'timeout' }), intent()), false);
});

test('explicit resend needs the identical bytes and unchanged consent (AMT-13, AMT-14)', () => {
  assert.equal(mayResend(intent(), draft(), '2026-12-15'), true);
  assert.equal(mayResend(intent(), draft(), '2027-01-01'), false, 'notice changed during uncertainty: status only');
  assert.equal(mayResend(intent(), null, '2026-12-15'), false, 'local copy removed');
  assert.equal(mayResend(intent(), draft({ requestId: crypto.randomUUID() }), '2026-12-15'), false, 'a newer recording is never sent under the old intent');
  assert.equal(mayResend(intent(), draft({ consentVersion: null }), '2026-12-15'), false);
  assert.equal(mayResend(intent(), draft({ date: '2026-12-14' }), '2026-12-15'), false);
});

test('display formatting: IST instants, calendar dates, clock and the 10:24 AM countdown (CT11)', () => {
  // 10:24 IST leaves 13 h 36 min until the next IST midnight.
  const now = Date.parse('2026-12-15T10:24:00+05:30');
  const nextReset = Date.parse('2026-12-16T00:00:00+05:30');
  assert.equal(formatRemaining(nextReset - now), '13h 36m');
  assert.equal(formatRemaining(30_000), '0h 1m', 'rounds up partial minutes');
  assert.equal(formatRemaining(-5_000), '0h 0m');
  assert.match(formatIstInstant('2026-12-15T04:54:00Z'), /15 Dec 2026, 10:24\s?am IST/i);
  assert.match(formatIstInstant('2026-12-15T18:30:00Z'), /16 Dec 2026, 12:00\s?am IST/i, 'midnight IST is the next day');
  assert.match(formatCalendarDate('2028-02-29'), /^Tue, 29 Feb,? 2028$/, 'leap day renders in the IST calendar');
  assert.equal(formatClock(29_999), '0:29');
  assert.equal(formatClock(30_000), '0:30');
});
