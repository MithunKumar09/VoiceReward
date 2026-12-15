import type { Dashboard } from '../../../lib/contracts.ts';
import { toDashboard } from '../../../server/dashboard.ts';
import { rpcGetDashboard } from '../../../server/database.ts';
import { jsonResponse } from '../../../server/http.ts';
import { beginRoute, rpcFailure } from '../../../server/route.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request): Promise<Response> {
  const begun = await beginRoute(request, 'dashboard', { mutation: false });
  if (!begun.ok) return begun.response;
  const { context } = begun;

  let raw: unknown;
  try {
    raw = await rpcGetDashboard(context.config, context.userId, null, null);
  } catch (error) {
    return rpcFailure(context, error, 'dashboard');
  }
  let dashboard: Dashboard;
  try {
    dashboard = toDashboard(raw, context.config.submissionsEnabled);
  } catch {
    return context.fail(503, 'TEMPORARY_FAILURE', 'dashboard_contract_error', { retryable: true });
  }
  return context.done(jsonResponse(200, dashboard, context.correlationId), 'dashboard_ok');
}
