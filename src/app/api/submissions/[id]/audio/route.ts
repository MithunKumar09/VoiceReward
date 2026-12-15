import { isUuid, parseDeletionResponse, type DeletionResponse } from '../../../../../lib/contracts.ts';
import { rpcDeleteSubmissionAudio } from '../../../../../server/database.ts';
import { jsonResponse } from '../../../../../server/http.ts';
import { beginRoute, rpcFailure } from '../../../../../server/route.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Deletes the stored audio of one of the caller's submissions. The row, XP and completion remain. Repeating
 * the request succeeds. Works while intake is suspended. Never reveals whether another account's row exists.
 */
export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const begun = await beginRoute(request, 'audio_deletion', { mutation: true });
  if (!begun.ok) return begun.response;
  const { context } = begun;

  const { id } = await params;
  if (!isUuid(id)) return context.fail(400, 'INVALID_REQUEST', 'deletion_invalid_id');

  let raw: unknown;
  try {
    raw = await rpcDeleteSubmissionAudio(context.config, context.userId, id.toLowerCase());
  } catch (error) {
    return rpcFailure(context, error, 'deletion');
  }
  if (typeof raw === 'object' && raw !== null && (raw as { outcome?: unknown }).outcome === 'not_found') {
    return context.fail(404, 'NOT_FOUND', 'deletion_not_found');
  }
  let result: DeletionResponse;
  try {
    result = parseDeletionResponse(raw);
  } catch {
    return context.fail(503, 'TEMPORARY_FAILURE', 'deletion_contract_error', { retryable: true });
  }
  return context.done(jsonResponse(200, result, context.correlationId), 'deletion_' + result.outcome);
}
