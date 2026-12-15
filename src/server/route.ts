import 'server-only';
import type { ErrorCode } from '../lib/contracts.ts';
import { verifyRequest } from './auth.ts';
import { RpcError } from './database.ts';
import { getServerConfig, type ServerConfig } from './env.ts';
import { errorResponse, isSameOriginMutation, logEvent, newCorrelationId } from './http.ts';

export interface RouteContext {
  config: ServerConfig;
  userId: string;
  correlationId: string;
  fail(status: number, code: ErrorCode, outcome: string, options?: { retryable?: boolean; bytes?: number; detail?: string }): Response;
  done(response: Response, outcome: string, bytes?: number): Response;
}

/**
 * Common route preamble: correlation ID, fail-closed configuration, mutation origin check and verified
 * identity. Returns either a context or the response to send.
 */
export async function beginRoute(
  request: Request,
  operation: string,
  options: { mutation: boolean }
): Promise<{ ok: true; context: RouteContext } | { ok: false; response: Response }> {
  const correlationId = newCorrelationId();
  const startedAt = performance.now();
  let config: ServerConfig;
  try {
    config = getServerConfig();
  } catch (error) {
    logEvent({ operation, outcome: 'configuration_error', status: 503, correlationId, startedAt, release: 'unknown',
      detail: error instanceof Error ? error.message : 'unknown' });
    return { ok: false, response: errorResponse(503, 'TEMPORARY_FAILURE', correlationId, { retryable: true }) };
  }
  const log = (outcome: string, status: number, bytes?: number, detail?: string) => {
    logEvent({ operation, outcome, status, correlationId, startedAt, release: config.release,
      ...(bytes === undefined ? {} : { bytes }), ...(detail === undefined ? {} : { detail }) });
  };
  if (options.mutation && !isSameOriginMutation(request, config.appOrigin)) {
    log('origin_rejected', 403);
    return { ok: false, response: errorResponse(403, 'ORIGIN_REJECTED', correlationId) };
  }
  const identity = await verifyRequest(request, config);
  if (identity.kind !== 'verified') {
    const status = identity.kind === 'unauthenticated' ? 401 : 503;
    log(identity.kind === 'unauthenticated' ? 'auth_rejected' : 'auth_unavailable', status);
    return {
      ok: false,
      response: status === 401
        ? errorResponse(401, 'AUTH_REQUIRED', correlationId)
        : errorResponse(503, 'TEMPORARY_FAILURE', correlationId, { retryable: true })
    };
  }
  return {
    ok: true,
    context: {
      config,
      userId: identity.userId,
      correlationId,
      fail(status, code, outcome, failOptions = {}) {
        log(outcome, status, failOptions.bytes, failOptions.detail);
        return errorResponse(status, code, correlationId, { retryable: failOptions.retryable ?? false });
      },
      done(response, outcome, bytes) {
        log(outcome, response.status, bytes);
        return response;
      }
    }
  };
}

/** Maps a failed RPC to a safe response. Lock waits and timeouts are retryable and did not commit. */
export function rpcFailure(context: RouteContext, error: unknown, operation: string): Response {
  if (error instanceof RpcError) {
    if (error.sqlState === '23503') return context.fail(401, 'AUTH_REQUIRED', operation + '_account_missing');
    return context.fail(503, 'TEMPORARY_FAILURE', operation + (error.retryable ? '_lock_timeout' : '_rpc_error'),
      { retryable: true, detail: 'sqlstate=' + (error.sqlState ?? 'none') });
  }
  return context.fail(503, 'TEMPORARY_FAILURE', operation + '_unexpected',
    { retryable: true, detail: error instanceof Error ? error.name : 'unknown' });
}
