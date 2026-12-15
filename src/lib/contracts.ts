// Shared HTTP contracts and product constants. Imported by browser and server code; no runtime dependencies.

export const RESPONSE_LANGUAGES = ['en', 'kn'] as const;
export type LanguageCode = (typeof RESPONSE_LANGUAGES)[number];
// Kannada prompts and interface text await fluent review (plan section 13). Keep them disabled until then.
export const ENABLED_RESPONSE_LANGUAGES: readonly LanguageCode[] = ['en'];

export const XP_PER_CHALLENGE = 100;

export const RECORDING_LIMITS = {
  /** Client gate, measured from the MediaRecorder start event. */
  minElapsedMs: 10_000,
  /** Client auto-stop. */
  maxElapsedMs: 30_000,
  /** Server acceptance range for the parsed packet timeline. */
  minDurationMs: 9_500,
  maxDurationMs: 30_500,
  maxBytes: 524_288
} as const;

export const RECORDER_MIME_TYPE = 'audio/webm;codecs=opus';
export const RECORDER_BITS_PER_SECOND = 32_000;
export const CANONICAL_AUDIO_MIME = 'audio/webm';

export const LEVEL_THRESHOLDS = [0, 300, 700, 1_500, 3_000] as const;

export const SUBMISSION_HEADERS = {
  idempotencyKey: 'Idempotency-Key',
  challengeDate: 'X-Challenge-Date',
  challengeId: 'X-Challenge-Id',
  responseLanguage: 'X-Response-Language',
  consentVersion: 'X-Consent-Version',
  consentAccepted: 'X-Consent-Accepted'
} as const;

export const ERROR_CODES = [
  'INVALID_REQUEST', 'AUTH_REQUIRED', 'CONSENT_REQUIRED', 'ORIGIN_REJECTED', 'NOT_FOUND',
  'REQUEST_CONFLICT', 'CHALLENGE_EXPIRED', 'CHALLENGE_MISMATCH', 'FILE_TOO_LARGE', 'UNSUPPORTED_AUDIO',
  'INVALID_AUDIO', 'INVALID_DURATION', 'RATE_LIMITED', 'CAPACITY_REACHED', 'INTAKE_DISABLED', 'TEMPORARY_FAILURE'
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export interface ApiErrorBody {
  error: { code: ErrorCode; retryable: boolean; correlationId: string; retryAfterSeconds?: number };
}

export interface Prompt {
  en: string;
  kn: string;
}

export interface Receipt {
  submissionId: string;
  challengeDate: string;
  challengeId: number;
  prompt: Prompt;
  languageCode: LanguageCode;
  acceptedAt: string;
  xpAmount: number;
  durationMs: number;
  audioDeleted: boolean;
}

export type SubmissionOutcome = 'accepted' | 'replayed' | 'already_completed';

export interface SubmissionResponse {
  outcome: SubmissionOutcome;
  /** False when another request won this account's date. */
  requestMatch: boolean;
  receipt: Receipt;
}

export type StatusResponse =
  | { status: 'completed'; requestMatch: boolean | null; receipt: Receipt }
  | { status: 'open' }
  | { status: 'expired' }
  | { status: 'request_conflict' };

/** Logical audio deletion. XP, metadata and completion are preserved. */
export interface DeletionResponse {
  outcome: 'deleted' | 'already_deleted';
  audioDeletedAt: string;
}

export type IntakeReason = 'intake_disabled' | 'capacity_reached';

export interface Dashboard {
  serverNow: string;
  today: string;
  timeZone: 'Asia/Kolkata';
  nextResetAt: string;
  challenge: { id: number; prompt: Prompt } | null;
  consentVersion: string;
  xpAmount: number;
  todayReceipt: Receipt | null;
  totalXp: number;
  currentStreak: number;
  bestStreak: number;
  level: number;
  activity: { date: string; completed: boolean }[];
  recentRewards: { submissionId: string; challengeDate: string; xpAmount: number; acceptedAt: string }[];
  retainedRecordings: { submissionId: string; challengeDate: string }[];
  intake: { open: boolean; reason: IntakeReason | null };
  languages: LanguageCode[];
}

// ---------- validation helpers ----------

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_PATTERN.test(value);
}

/** Strict YYYY-MM-DD that names a real calendar date. */
export function isIsoDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value + 'T00:00:00Z');
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function isLanguageCode(value: unknown): value is LanguageCode {
  return typeof value === 'string' && (RESPONSE_LANGUAGES as readonly string[]).includes(value);
}

export function isEnabledLanguage(value: unknown): value is LanguageCode {
  return isLanguageCode(value) && ENABLED_RESPONSE_LANGUAGES.includes(value);
}

export interface LevelProgress {
  level: number;
  minXp: number;
  nextMinXp: number | null;
  /** 0-100, threshold-relative. 100 at the maximum level. */
  percent: number;
}

export function levelProgress(totalXp: number): LevelProgress {
  let index = 0;
  let minXp = 0;
  LEVEL_THRESHOLDS.forEach((threshold, i) => {
    if (totalXp >= threshold) {
      index = i;
      minXp = threshold;
    }
  });
  const next = LEVEL_THRESHOLDS[index + 1];
  if (next === undefined) return { level: index + 1, minXp, nextMinXp: null, percent: 100 };
  return { level: index + 1, minXp, nextMinXp: next, percent: ((totalXp - minXp) / (next - minXp)) * 100 };
}

// ---------- structural parsers (throw on contract violation) ----------

export class ContractError extends Error {
  constructor(path: string) {
    super('Contract violation at ' + path);
    this.name = 'ContractError';
  }
}

type Json = Record<string, unknown>;

function object(value: unknown, path: string): Json {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new ContractError(path);
  return value as Json;
}
function string(value: unknown, path: string): string {
  if (typeof value !== 'string') throw new ContractError(path);
  return value;
}
function integer(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) throw new ContractError(path);
  return value;
}
function boolean(value: unknown, path: string): boolean {
  if (typeof value !== 'boolean') throw new ContractError(path);
  return value;
}
function array(value: unknown, path: string): unknown[] {
  if (!Array.isArray(value)) throw new ContractError(path);
  return value;
}
function date(value: unknown, path: string): string {
  if (!isIsoDate(value)) throw new ContractError(path);
  return value;
}
function instant(value: unknown, path: string): string {
  const text = string(value, path);
  if (Number.isNaN(Date.parse(text))) throw new ContractError(path);
  return text;
}
function uuid(value: unknown, path: string): string {
  if (!isUuid(value)) throw new ContractError(path);
  return value;
}

function parsePrompt(value: unknown, path: string): Prompt {
  const o = object(value, path);
  return { en: string(o.en, path + '.en'), kn: string(o.kn, path + '.kn') };
}

export function parseReceipt(value: unknown, path = 'receipt'): Receipt {
  const o = object(value, path);
  const languageCode = o.languageCode;
  if (!isLanguageCode(languageCode)) throw new ContractError(path + '.languageCode');
  return {
    submissionId: uuid(o.submissionId, path + '.submissionId'),
    challengeDate: date(o.challengeDate, path + '.challengeDate'),
    challengeId: integer(o.challengeId, path + '.challengeId'),
    prompt: parsePrompt(o.prompt, path + '.prompt'),
    languageCode,
    acceptedAt: instant(o.acceptedAt, path + '.acceptedAt'),
    xpAmount: integer(o.xpAmount, path + '.xpAmount'),
    durationMs: integer(o.durationMs, path + '.durationMs'),
    audioDeleted: boolean(o.audioDeleted, path + '.audioDeleted')
  };
}

export function parseSubmissionResponse(value: unknown): SubmissionResponse {
  const o = object(value, 'submission');
  const outcome = o.outcome;
  if (outcome !== 'accepted' && outcome !== 'replayed' && outcome !== 'already_completed') {
    throw new ContractError('submission.outcome');
  }
  return { outcome, requestMatch: boolean(o.requestMatch, 'submission.requestMatch'), receipt: parseReceipt(o.receipt) };
}

export function parseStatusResponse(value: unknown): StatusResponse {
  const o = object(value, 'status');
  switch (o.status) {
    case 'completed': {
      const match = o.requestMatch;
      if (match !== null && typeof match !== 'boolean') throw new ContractError('status.requestMatch');
      return { status: 'completed', requestMatch: match, receipt: parseReceipt(o.receipt) };
    }
    case 'open':
    case 'expired':
    case 'request_conflict':
      return { status: o.status };
    default:
      throw new ContractError('status.status');
  }
}

export function parseDashboard(value: unknown): Dashboard {
  const o = object(value, 'dashboard');
  const challenge = o.challenge === null ? null : object(o.challenge, 'dashboard.challenge');
  const intake = object(o.intake, 'dashboard.intake');
  const reason = intake.reason;
  if (reason !== null && reason !== 'intake_disabled' && reason !== 'capacity_reached') {
    throw new ContractError('dashboard.intake.reason');
  }
  if (o.timeZone !== 'Asia/Kolkata') throw new ContractError('dashboard.timeZone');
  return {
    serverNow: instant(o.serverNow, 'dashboard.serverNow'),
    today: date(o.today, 'dashboard.today'),
    timeZone: o.timeZone,
    nextResetAt: instant(o.nextResetAt, 'dashboard.nextResetAt'),
    challenge: challenge === null ? null : {
      id: integer(challenge.id, 'dashboard.challenge.id'),
      prompt: parsePrompt(challenge.prompt, 'dashboard.challenge.prompt')
    },
    consentVersion: string(o.consentVersion, 'dashboard.consentVersion'),
    xpAmount: integer(o.xpAmount, 'dashboard.xpAmount'),
    todayReceipt: o.todayReceipt === null ? null : parseReceipt(o.todayReceipt, 'dashboard.todayReceipt'),
    totalXp: integer(o.totalXp, 'dashboard.totalXp'),
    currentStreak: integer(o.currentStreak, 'dashboard.currentStreak'),
    bestStreak: integer(o.bestStreak, 'dashboard.bestStreak'),
    level: integer(o.level, 'dashboard.level'),
    activity: array(o.activity, 'dashboard.activity').map((item, i) => {
      const a = object(item, `dashboard.activity[${i}]`);
      return { date: date(a.date, `dashboard.activity[${i}].date`), completed: boolean(a.completed, `dashboard.activity[${i}].completed`) };
    }),
    recentRewards: array(o.recentRewards, 'dashboard.recentRewards').map((item, i) => {
      const r = object(item, `dashboard.recentRewards[${i}]`);
      return {
        submissionId: uuid(r.submissionId, `dashboard.recentRewards[${i}].submissionId`),
        challengeDate: date(r.challengeDate, `dashboard.recentRewards[${i}].challengeDate`),
        xpAmount: integer(r.xpAmount, `dashboard.recentRewards[${i}].xpAmount`),
        acceptedAt: instant(r.acceptedAt, `dashboard.recentRewards[${i}].acceptedAt`)
      };
    }),
    retainedRecordings: array(o.retainedRecordings, 'dashboard.retainedRecordings').map((item, i) => {
      const r = object(item, `dashboard.retainedRecordings[${i}]`);
      return {
        submissionId: uuid(r.submissionId, `dashboard.retainedRecordings[${i}].submissionId`),
        challengeDate: date(r.challengeDate, `dashboard.retainedRecordings[${i}].challengeDate`)
      };
    }),
    intake: { open: boolean(intake.open, 'dashboard.intake.open'), reason },
    languages: array(o.languages, 'dashboard.languages').map((item, i) => {
      if (!isLanguageCode(item)) throw new ContractError(`dashboard.languages[${i}]`);
      return item;
    })
  };
}

export function parseDeletionResponse(value: unknown): DeletionResponse {
  const o = object(value, 'deletion');
  if (o.outcome !== 'deleted' && o.outcome !== 'already_deleted') throw new ContractError('deletion.outcome');
  return { outcome: o.outcome, audioDeletedAt: instant(o.audioDeletedAt, 'deletion.audioDeletedAt') };
}

export function parseApiError(value: unknown): ApiErrorBody['error'] | null {
  if (typeof value !== 'object' || value === null) return null;
  const error = (value as Json).error;
  if (typeof error !== 'object' || error === null) return null;
  const e = error as Json;
  const code = ERROR_CODES.find(known => known === e.code);
  if (code === undefined || typeof e.retryable !== 'boolean' || typeof e.correlationId !== 'string') return null;
  return {
    code,
    retryable: e.retryable,
    correlationId: e.correlationId,
    ...(typeof e.retryAfterSeconds === 'number' ? { retryAfterSeconds: e.retryAfterSeconds } : {})
  };
}
