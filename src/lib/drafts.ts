import { openDB, type DBSchema, type IDBPDatabase, type IDBPTransaction } from 'idb';
import { RECORDING_LIMITS, isEnabledLanguage, isIsoDate, isUuid, type LanguageCode } from './contracts.ts';

// Local draft and submission-intent storage (plan section 11). Every mutation runs in one read-write
// transaction spanning both stores: read both records, verify owner, date and expected request UUID, then
// mutate. A failed guard aborts the whole transaction, so neither store partially commits.

export const DRAFT_SCHEMA_VERSION = 1;

export interface Draft {
  schemaVersion: typeof DRAFT_SCHEMA_VERSION;
  owner: string;
  date: string;
  challengeId: number;
  requestId: string;
  languageCode: LanguageCode;
  blob: Blob;
  mimeType: string;
  byteCount: number;
  /** Monotonic capture length measured from the MediaRecorder start event. Provisional, never sent. */
  recordedMs: number;
  /** Bound when the intent is committed. Frozen afterwards. */
  consentVersion: string | null;
  createdAt: string;
}

export interface SubmissionIntent {
  owner: string;
  date: string;
  requestId: string;
  consentVersion: string;
  /** True once any transmission may have happened without a definitive answer, or after a reload. */
  uncertain: boolean;
  intendedAt: string;
}

export interface LocalState {
  draft: Draft | null;
  intent: SubmissionIntent | null;
}

interface Schema extends DBSchema {
  drafts: { key: [string, string]; value: Draft };
  submission_intents: { key: [string, string]; value: SubmissionIntent; indexes: { by_owner: string } };
}

type Stores = ('drafts' | 'submission_intents')[];
type Tx = IDBPTransaction<Schema, Stores, 'readwrite'>;

export class LocalConflictError extends Error {
  constructor(operation: string) {
    super('Local state changed before ' + operation);
    this.name = 'LocalConflictError';
  }
}

const STORES: Stores = ['drafts', 'submission_intents'];
let database: Promise<IDBPDatabase<Schema>> | undefined;

function db(): Promise<IDBPDatabase<Schema>> {
  database ??= openDB<Schema>('voicereward', 1, {
    upgrade(upgradeDb) {
      upgradeDb.createObjectStore('drafts', { keyPath: ['owner', 'date'] });
      const intents = upgradeDb.createObjectStore('submission_intents', { keyPath: ['owner', 'date'] });
      intents.createIndex('by_owner', 'owner');
    },
    blocking() {
      // A newer schema in another tab: close so it can upgrade, and reopen lazily.
      void database?.then(open => { open.close(); });
      database = undefined;
    }
  });
  return database;
}

function validDraft(value: Draft | undefined, owner: string, date: string): Draft | null {
  if (!value) return null;
  const version: unknown = value.schemaVersion; // stored data is untrusted
  const ok = version === DRAFT_SCHEMA_VERSION && value.owner === owner && value.date === date
    && isUuid(value.requestId) && isEnabledLanguage(value.languageCode)
    && Number.isInteger(value.challengeId) && value.challengeId >= 1 && value.challengeId <= 14
    && value.blob instanceof Blob && value.blob.size === value.byteCount
    && value.byteCount > 0 && value.byteCount <= RECORDING_LIMITS.maxBytes
    && value.mimeType.startsWith('audio/webm')
    && (value.consentVersion === null || typeof value.consentVersion === 'string');
  return ok ? value : null;
}

function validIntent(value: SubmissionIntent | undefined, owner: string, date: string): SubmissionIntent | null {
  if (!value) return null;
  return value.owner === owner && value.date === date && isUuid(value.requestId)
    && typeof value.consentVersion === 'string' && typeof value.uncertain === 'boolean'
    ? value
    : null;
}

/**
 * Runs `body` in one read-write transaction over both stores. A thrown guard aborts every write.
 * Exported so adapter tests can prove that a failure after a write commits nothing.
 */
export async function localTransaction<T>(owner: string, date: string, operation: string,
  body: (tx: Tx, state: LocalState) => Promise<T>): Promise<T> {
  const tx = (await db()).transaction(STORES, 'readwrite');
  const done = tx.done;
  try {
    const key: [string, string] = [owner, date];
    const [rawDraft, rawIntent] = await Promise.all([tx.objectStore('drafts').get(key), tx.objectStore('submission_intents').get(key)]);
    const draft = validDraft(rawDraft, owner, date);
    const intent = validIntent(rawIntent, owner, date);
    // An unreadable record is never silently overwritten or treated as absent.
    if ((rawDraft && !draft) || (rawIntent && !intent)) throw new LocalConflictError(operation);
    const result = await body(tx, { draft, intent });
    await done;
    return result;
  } catch (error) {
    try {
      tx.abort();
    } catch {
      // Already finished or aborted.
    }
    await done.catch(() => undefined);
    throw error;
  }
}

export async function readLocalState(owner: string, date: string): Promise<LocalState> {
  const tx = (await db()).transaction(STORES, 'readonly');
  const key: [string, string] = [owner, date];
  const [draft, intent] = await Promise.all([tx.objectStore('drafts').get(key), tx.objectStore('submission_intents').get(key)]);
  await tx.done;
  return { draft: validDraft(draft, owner, date), intent: validIntent(intent, owner, date) };
}

/** Unresolved intents for this account on dates other than `today`, oldest first. */
export async function readOtherIntents(owner: string, today: string): Promise<SubmissionIntent[]> {
  const all = await (await db()).getAllFromIndex('submission_intents', 'by_owner', owner);
  return all
    .filter(intent => intent.date !== today && isIsoDate(intent.date) && validIntent(intent, owner, intent.date))
    .sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * Finalized drafts of this account for dates before `today` with no unresolved intent. They can never be
 * submitted. The user is told and may discard them. Nothing is reassigned to a newer date.
 */
export async function readStaleDrafts(owner: string, today: string): Promise<Draft[]> {
  const tx = (await db()).transaction(STORES, 'readonly');
  const [drafts, intents] = await Promise.all([
    tx.objectStore('drafts').getAll(IDBKeyRange.bound([owner, ''], [owner, today], false, true)),
    tx.objectStore('submission_intents').index('by_owner').getAll(owner)
  ]);
  await tx.done;
  const pending = new Set(intents.map(intent => intent.date));
  return drafts.flatMap(value => {
    const draft = isIsoDate(value.date) ? validDraft(value, owner, value.date) : null;
    return draft && !pending.has(draft.date) ? [draft] : [];
  });
}

/**
 * Saves a finalized recording. `replaces` is null to create, or the exact request UUID being re-recorded.
 * Never overwrites another tab's draft and never replaces anything bound to an intent.
 */
export function saveDraft(draft: Draft, replaces: string | null): Promise<void> {
  return localTransaction(draft.owner, draft.date, 'save', async (tx, state) => {
    if (state.intent) throw new LocalConflictError('save');
    if ((state.draft?.requestId ?? null) !== replaces) throw new LocalConflictError('save');
    await tx.objectStore('drafts').put(draft);
  });
}

/** Atomically binds consent to the saved draft and commits the immutable intent. Idempotent for the same UUID. */
export function commitIntent(owner: string, date: string, requestId: string, consentVersion: string): Promise<SubmissionIntent> {
  return localTransaction(owner, date, 'commit', async (tx, state) => {
    if (state.draft?.requestId !== requestId) throw new LocalConflictError('commit');
    if (state.intent) {
      if (state.intent.requestId !== requestId || state.intent.consentVersion !== consentVersion) {
        throw new LocalConflictError('commit');
      }
      return state.intent;
    }
    const intent: SubmissionIntent = { owner, date, requestId, consentVersion, uncertain: false, intendedAt: new Date().toISOString() };
    await tx.objectStore('drafts').put({ ...state.draft, consentVersion });
    await tx.objectStore('submission_intents').put(intent);
    return intent;
  });
}

/** Records that the outcome of a transmission is unknown. Monotonic: never cleared except by settlement. */
export function markUncertain(owner: string, date: string, requestId: string): Promise<void> {
  return localTransaction(owner, date, 'mark', async (tx, state) => {
    if (state.intent?.requestId !== requestId) throw new LocalConflictError('mark');
    if (!state.intent.uncertain) await tx.objectStore('submission_intents').put({ ...state.intent, uncertain: true });
  });
}

/**
 * After a definitive rejection with no earlier uncertainty, removes the intent and unbinds consent so the draft
 * is reviewed and agreed to again. Refused once any attempt was uncertain.
 */
export function releaseIntent(owner: string, date: string, requestId: string): Promise<void> {
  return localTransaction(owner, date, 'release', async (tx, state) => {
    if (state.intent?.requestId !== requestId || state.intent.uncertain) throw new LocalConflictError('release');
    await tx.objectStore('submission_intents').delete([owner, date]);
    if (state.draft?.requestId === requestId) await tx.objectStore('drafts').put({ ...state.draft, consentVersion: null });
  });
}

/** Removes the expected unsubmitted draft. Refused while an intent exists. */
export function discardDraft(owner: string, date: string, requestId: string): Promise<void> {
  return localTransaction(owner, date, 'discard', async (tx, state) => {
    if (state.intent || state.draft?.requestId !== requestId) throw new LocalConflictError('discard');
    await tx.objectStore('drafts').delete([owner, date]);
  });
}

/**
 * During uncertainty, removes only the matching recording bytes after the user confirms. The intent stays, so
 * status checks continue and a later acceptance is still recognized. The bytes can no longer be re-sent.
 */
export function discardLocalCopy(owner: string, date: string, requestId: string): Promise<void> {
  return localTransaction(owner, date, 'discard_copy', async (tx, state) => {
    if (state.intent?.requestId !== requestId) throw new LocalConflictError('discard_copy');
    if (state.draft?.requestId === requestId) await tx.objectStore('drafts').delete([owner, date]);
  });
}

/**
 * Clears local state after terminal server reconciliation (completed or expired). Removes only records that
 * carry `requestId`, so a newer draft is never removed.
 */
export function settle(owner: string, date: string, requestId: string): Promise<void> {
  return localTransaction(owner, date, 'settle', async (tx, state) => {
    if (state.draft?.requestId === requestId) await tx.objectStore('drafts').delete([owner, date]);
    if (state.intent?.requestId === requestId) await tx.objectStore('submission_intents').delete([owner, date]);
  });
}
