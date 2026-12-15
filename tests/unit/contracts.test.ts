import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isIsoDate, isUuid, levelProgress, parseApiError, parseStatusResponse } from '../../src/lib/contracts.ts';
import { isSupportedAudioType, parseStatusQuery, parseSubmissionHeaders } from '../../src/server/requests.ts';

test('strict ISO calendar dates', () => {
  for (const ok of ['2026-12-15', '2028-02-29', '2026-01-01']) assert.equal(isIsoDate(ok), true, ok);
  for (const bad of ['2026-02-29', '2026-13-01', '2026-12-1', '2026-12-15T00:00:00Z', ' 2026-12-15', '', null]) {
    assert.equal(isIsoDate(bad), false, String(bad));
  }
});

test('UUIDs', () => {
  assert.equal(isUuid(crypto.randomUUID()), true);
  assert.equal(isUuid('00000000-0000-0000-0000-000000000000'), false, 'nil UUID has no version');
  assert.equal(isUuid('not-a-uuid'), false);
});

test('level progress is threshold-relative', () => {
  assert.deepEqual(levelProgress(0), { level: 1, minXp: 0, nextMinXp: 300, percent: 0 });
  assert.deepEqual(levelProgress(800), { level: 3, minXp: 700, nextMinXp: 1_500, percent: 12.5 });
  assert.deepEqual(levelProgress(299).level, 1);
  assert.deepEqual(levelProgress(300).level, 2);
  assert.deepEqual(levelProgress(1_500).level, 4);
  assert.deepEqual(levelProgress(3_000), { level: 5, minXp: 3_000, nextMinXp: null, percent: 100 });
  assert.deepEqual(levelProgress(9_900), { level: 5, minXp: 3_000, nextMinXp: null, percent: 100 });
});

function headers(overrides: Record<string, string | null> = {}): Headers {
  const base: Record<string, string | null> = {
    'Idempotency-Key': '6f1c2a4e-8b7d-4c3a-9e2f-1a2b3c4d5e6f',
    'X-Challenge-Date': '2026-12-15',
    'X-Challenge-Id': '14',
    'X-Response-Language': 'en',
    'X-Consent-Version': '2026-12-15',
    'X-Consent-Accepted': 'true',
    'Content-Type': 'audio/webm;codecs=opus',
    'Content-Length': '120000',
    ...overrides
  };
  const result = new Headers();
  for (const [name, value] of Object.entries(base)) if (value !== null) result.set(name, value);
  return result;
}

test('submission headers: valid request', () => {
  assert.deepEqual(parseSubmissionHeaders(headers()), {
    ok: true,
    value: { requestId: '6f1c2a4e-8b7d-4c3a-9e2f-1a2b3c4d5e6f', challengeDate: '2026-12-15', challengeId: 14,
      languageCode: 'en', consentVersion: '2026-12-15' }
  });
});

test('submission headers: each failure maps to its stable code', () => {
  const cases: [Record<string, string | null>, number, string][] = [
    [{ 'Idempotency-Key': null }, 400, 'INVALID_REQUEST'],
    [{ 'Idempotency-Key': 'abc' }, 400, 'INVALID_REQUEST'],
    [{ 'X-Challenge-Date': '2026-02-30' }, 400, 'INVALID_REQUEST'],
    [{ 'X-Challenge-Id': '15' }, 400, 'INVALID_REQUEST'],
    [{ 'X-Challenge-Id': '01' }, 400, 'INVALID_REQUEST'],
    [{ 'X-Response-Language': 'kn' }, 400, 'INVALID_REQUEST'],
    [{ 'X-Response-Language': 'fr' }, 400, 'INVALID_REQUEST'],
    [{ 'X-Consent-Accepted': null }, 403, 'CONSENT_REQUIRED'],
    [{ 'X-Consent-Accepted': 'yes' }, 403, 'CONSENT_REQUIRED'],
    [{ 'X-Consent-Version': '' }, 403, 'CONSENT_REQUIRED'],
    [{ 'X-Consent-Version': 'v'.repeat(65) }, 403, 'CONSENT_REQUIRED'],
    [{ 'Content-Type': 'audio/ogg' }, 415, 'UNSUPPORTED_AUDIO'],
    [{ 'Content-Type': 'audio/webm;codecs=vorbis' }, 415, 'UNSUPPORTED_AUDIO'],
    [{ 'Content-Encoding': 'gzip' }, 415, 'UNSUPPORTED_AUDIO'],
    [{ 'Content-Length': '524289' }, 413, 'FILE_TOO_LARGE']
  ];
  for (const [override, status, code] of cases) {
    assert.deepEqual(parseSubmissionHeaders(headers(override)), { ok: false, status, code }, JSON.stringify(override));
  }
});

test('audio content types', () => {
  for (const ok of ['audio/webm', 'Audio/WebM', 'audio/webm;codecs=opus', 'audio/webm; codecs="opus"']) {
    assert.equal(isSupportedAudioType(ok), true, ok);
  }
  for (const bad of [null, 'video/webm', 'audio/webm;codecs=opus;x=1', 'audio/webmx', 'application/octet-stream']) {
    assert.equal(isSupportedAudioType(bad), false, String(bad));
  }
});

test('status query', () => {
  const url = (query: string) => new URL('http://127.0.0.1/api/submissions/status' + query);
  assert.deepEqual(parseStatusQuery(url('?date=2026-12-15')), { ok: true, value: { date: '2026-12-15', requestId: null } });
  assert.equal(parseStatusQuery(url('')).ok, false);
  assert.equal(parseStatusQuery(url('?date=2026-12-15&date=2026-12-14')).ok, false);
  assert.equal(parseStatusQuery(url('?date=2026-12-15&requestId=x')).ok, false);
});

test('response parsers reject contract violations', () => {
  assert.deepEqual(parseStatusResponse({ status: 'open' }), { status: 'open' });
  assert.throws(() => parseStatusResponse({ status: 'completed', requestMatch: true, receipt: {} }));
  assert.throws(() => parseStatusResponse({ status: 'unknown' }));
  assert.equal(parseApiError({ error: { code: 'NOT_A_CODE', retryable: false, correlationId: 'x' } }), null);
  assert.deepEqual(parseApiError({ error: { code: 'RATE_LIMITED', retryable: true, correlationId: 'c', retryAfterSeconds: 5 } }),
    { code: 'RATE_LIMITED', retryable: true, correlationId: 'c', retryAfterSeconds: 5 });
});
