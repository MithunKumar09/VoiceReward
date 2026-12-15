import 'server-only';
import { randomUUID } from 'node:crypto';
import type { ApiErrorBody, ErrorCode } from '../lib/contracts.ts';

const NO_STORE = 'private, no-store';

export function newCorrelationId(): string {
  return randomUUID();
}

export function jsonResponse(status: number, body: unknown, correlationId: string): Response {
  return Response.json(body, {
    status,
    headers: { 'Cache-Control': NO_STORE, 'X-Correlation-Id': correlationId }
  });
}

export function errorResponse(
  status: number,
  code: ErrorCode,
  correlationId: string,
  options: { retryable?: boolean; retryAfterSeconds?: number } = {}
): Response {
  const body: ApiErrorBody = {
    error: {
      code,
      retryable: options.retryable ?? false,
      correlationId,
      ...(options.retryAfterSeconds === undefined ? {} : { retryAfterSeconds: options.retryAfterSeconds })
    }
  };
  const response = jsonResponse(status, body, correlationId);
  if (options.retryAfterSeconds !== undefined) response.headers.set('Retry-After', String(options.retryAfterSeconds));
  return response;
}

/** Mutations must come from the configured browser origin. Fetch metadata, when sent, must agree. */
export function isSameOriginMutation(request: Request, appOrigin: string): boolean {
  if (request.headers.get('origin') !== appOrigin) return false;
  const site = request.headers.get('sec-fetch-site');
  return site === null || site === 'same-origin';
}

export type BodyResult =
  | { ok: true; bytes: Uint8Array<ArrayBuffer> }
  | { ok: false; reason: 'too_large' | 'empty' | 'invalid_length' };

/**
 * Reads the request body incrementally with a hard cap on actual bytes, even without Content-Length.
 * Returns one standalone buffer (offset 0) for the media inspector.
 */
export async function readBoundedBody(request: Request, maxBytes: number): Promise<BodyResult> {
  const declared = request.headers.get('content-length');
  if (declared !== null) {
    if (!/^\d{1,10}$/.test(declared)) return { ok: false, reason: 'invalid_length' };
    if (Number(declared) > maxBytes) return { ok: false, reason: 'too_large' };
  }
  if (!request.body) return { ok: false, reason: 'empty' };
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      return { ok: false, reason: 'too_large' };
    }
    chunks.push(value);
  }
  if (total === 0) return { ok: false, reason: 'empty' };
  const bytes = new Uint8Array(new ArrayBuffer(total));
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, bytes };
}

function sizeBucket(bytes: number): string {
  if (bytes < 65_536) return '<64KiB';
  if (bytes < 131_072) return '64-128KiB';
  if (bytes < 262_144) return '128-256KiB';
  return '256-512KiB';
}

export interface LogFields {
  operation: string;
  outcome: string;
  status: number;
  correlationId: string;
  startedAt: number;
  release: string;
  bytes?: number;
  detail?: string;
}

/** Sanitized structured log line. Never pass bodies, tokens, keys, identifiers or raw provider errors. */
export function logEvent(fields: LogFields): void {
  const line = {
    ts: new Date().toISOString(),
    operation: fields.operation,
    outcome: fields.outcome,
    status: fields.status,
    correlationId: fields.correlationId,
    elapsedMs: Math.round(performance.now() - fields.startedAt),
    release: fields.release,
    ...(fields.bytes === undefined ? {} : { size: sizeBucket(fields.bytes) }),
    ...(fields.detail === undefined ? {} : { detail: fields.detail })
  };
  if (fields.status >= 500) console.error(JSON.stringify(line));
  else console.info(JSON.stringify(line));
}
