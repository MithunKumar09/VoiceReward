import type { StatusResponse } from '../../../../lib/contracts.ts';
import { toStatus } from '../../../../server/dashboard.ts';
import { rpcGetDashboard } from '../../../../server/database.ts';
import { jsonResponse } from '../../../../server/http.ts';
import { parseStatusQuery } from '../../../../server/requests.ts';
import { beginRoute, rpcFailure } from '../../../../server/route.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Ownership-scoped reconciliation by date and optional request UUID. Never resends or returns media. */
export async function GET(request: Request): Promise<Response> {
  const begun = await beginRoute(request, 'submission_status', { mutation: false });
  if (!begun.ok) return begun.response;
  const { context } = begun;

  const query = parseStatusQuery(new URL(request.url));
  if (!query.ok) return context.fail(query.status, query.code, 'status_invalid_request');

  let raw: unknown;
  try {
    raw = await rpcGetDashboard(context.config, context.userId, query.value.date, query.value.requestId);
  } catch (error) {
    return rpcFailure(context, error, 'status');
  }
  let status: StatusResponse | 'future';
  try {
    status = toStatus(raw);
  } catch {
    return context.fail(503, 'TEMPORARY_FAILURE', 'status_contract_error', { retryable: true });
  }
  if (status === 'future') return context.fail(400, 'INVALID_REQUEST', 'status_future_date');
  return context.done(jsonResponse(200, status, context.correlationId), 'status_' + status.status);
}
