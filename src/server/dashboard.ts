import 'server-only';
import {
  ContractError,
  ENABLED_RESPONSE_LANGUAGES,
  parseDashboard,
  parseStatusResponse,
  type Dashboard,
  type StatusResponse
} from '../lib/contracts.ts';

function record(raw: unknown): Record<string, unknown> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new ContractError('rpc');
  return raw as Record<string, unknown>;
}

/** Builds the dashboard DTO from the RPC snapshot. The host intake switch can only close intake. */
export function toDashboard(raw: unknown, submissionsEnabled: boolean): Dashboard {
  const { intakeOpen, intakeReason, ...snapshot } = record(raw);
  delete snapshot.lookup; // reconciliation data belongs to the status route only
  const intake = submissionsEnabled
    ? { open: intakeOpen, reason: intakeReason ?? null }
    : { open: false, reason: 'intake_disabled' };
  return parseDashboard({ ...snapshot, intake, languages: [...ENABLED_RESPONSE_LANGUAGES] });
}

/** Extracts the reconciliation result. `future` dates are reported separately as invalid requests. */
export function toStatus(raw: unknown): StatusResponse | 'future' {
  const lookup = record(record(raw).lookup);
  if (lookup.status === 'future') return 'future';
  return parseStatusResponse(lookup);
}
