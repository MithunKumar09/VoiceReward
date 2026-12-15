'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchStatus, postSubmission } from '../../lib/api.ts';
import type { ErrorCode, LanguageCode, Receipt } from '../../lib/contracts.ts';
import {
  DRAFT_SCHEMA_VERSION,
  commitIntent,
  discardDraft,
  discardLocalCopy,
  markUncertain,
  readLocalState,
  readOtherIntents,
  readStaleDrafts,
  releaseIntent,
  saveDraft,
  settle,
  type Draft,
  type SubmissionIntent
} from '../../lib/drafts.ts';
import type { FinishedRecording } from '../recorder/recorder-state.ts';
import { classifyUploadFailure, mayReopenReview, mayResend } from './decisions.ts';

export interface Notice {
  tone: 'info' | 'warn' | 'error' | 'success';
  key: ErrorCode | 'generic' | 'offline' | 'saveFailed' | 'historical' | 'expiredOther';
  reference?: string;
  date?: string;
}

export type Flow =
  | { kind: 'loading' }
  | { kind: 'idle' }
  | { kind: 'review'; draft: Draft; save: 'saving' | 'saved' | 'failed'; replaces: string | null }
  | { kind: 'busy'; draft: Draft; step: 'persisting' | 'sending' }
  | {
      kind: 'reconciling';
      intent: SubmissionIntent;
      draft: Draft | null;
      status: 'checking' | 'open' | 'conflict' | 'unknown';
    }
  | { kind: 'confirmed'; receipt: Receipt; message: 'success' | 'already' | 'historical' }
  | { kind: 'expired'; intent: SubmissionIntent };

export interface ChallengeContext {
  today: string;
  challengeId: number;
}

const SECOND_CHECK_DELAY_MS = 3_000;

/** Reads a liveness ref through a call, so checks after an await are not narrowed away. */
function isLive(ref: { readonly current: boolean }): boolean {
  return ref.current;
}

/**
 * Submission controller: owns local draft and intent state for one account, transmission and reconciliation.
 * The durable intent is committed before any byte is sent and is treated as potentially sent from then on.
 */
export function useSubmission(userId: string, today: string | null, onCommitted: () => void) {
  const [flow, setFlow] = useState<Flow>({ kind: 'loading' });
  const [notice, setNotice] = useState<Notice | null>(null);
  /** Earlier-date recordings that were never sent and can no longer be submitted. */
  const [staleDrafts, setStaleDrafts] = useState<Draft[]>([]);
  const alive = useRef(true);
  const inFlight = useRef(false);
  const loadSequence = useRef(0);
  const timers = useRef<number[]>([]);
  const controller = useRef(new AbortController());
  const committed = useRef(onCommitted);
  useEffect(() => { committed.current = onCommitted; });

  useEffect(() => {
    alive.current = true;
    const abort = new AbortController();
    controller.current = abort;
    const pending = timers.current;
    return () => {
      alive.current = false;
      abort.abort();
      for (const timer of pending) window.clearTimeout(timer);
    };
  }, []);

  const confirm = useCallback(async (intentOrDraft: { date: string; requestId: string }, receipt: Receipt, requestMatch: boolean) => {
    // Settle only the records that carry this request UUID. A newer draft is never removed.
    await settle(userId, intentOrDraft.date, intentOrDraft.requestId).catch(() => undefined);
    if (!isLive(alive)) return;
    committed.current();
    setFlow({
      kind: 'confirmed',
      receipt,
      message: !requestMatch ? 'already' : receipt.challengeDate === today ? 'success' : 'historical'
    });
  }, [userId, today]);

  /** Checks status now and, if still open and allowed, once more after about three seconds. */
  const check = useCallback(async (intent: SubmissionIntent, draft: Draft | null, allowSecondCheck: boolean): Promise<void> => {
    setFlow({ kind: 'reconciling', intent, draft, status: 'checking' });
    let result = await fetchStatus(userId, intent.date, intent.requestId, controller.current.signal);
    if (allowSecondCheck && result.ok && result.data.status === 'open' && isLive(alive)) {
      await new Promise<void>(resolve => { timers.current.push(window.setTimeout(resolve, SECOND_CHECK_DELAY_MS)); });
      if (!isLive(alive)) return;
      result = await fetchStatus(userId, intent.date, intent.requestId, controller.current.signal);
    }
    if (!isLive(alive)) return;
    if (!result.ok) {
      if (result.kind === 'aborted') return;
      setNotice(result.kind === 'network' ? { tone: 'warn', key: 'offline' }
        : result.kind === 'auth' ? { tone: 'error', key: 'AUTH_REQUIRED' }
        : { tone: 'error', key: 'generic', ...(result.kind === 'http' && result.error ? { reference: result.error.correlationId } : {}) });
      setFlow({ kind: 'reconciling', intent, draft, status: 'unknown' });
      return;
    }
    const status = result.data;
    switch (status.status) {
      case 'completed':
        await confirm(intent, status.receipt, status.requestMatch !== false);
        return;
      case 'expired':
        await settle(userId, intent.date, intent.requestId).catch(() => undefined);
        if (isLive(alive)) setFlow({ kind: 'expired', intent });
        return;
      case 'request_conflict':
        setFlow({ kind: 'reconciling', intent, draft, status: 'conflict' });
        return;
      case 'open':
        setFlow({ kind: 'reconciling', intent, draft, status: 'open' });
    }
  }, [userId, confirm]);

  const send = useCallback(async (draft: Draft, intent: SubmissionIntent) => {
    setFlow({ kind: 'busy', draft, step: 'sending' });
    const result = await postSubmission(userId, draft, intent.consentVersion, controller.current.signal);
    if (!isLive(alive)) return;
    if (result.ok) {
      await confirm(intent, result.data.receipt, result.data.requestMatch);
      return;
    }
    const outcome = classifyUploadFailure(result);
    if (outcome.kind === 'aborted') return;
    if (outcome.kind === 'auth') {
      setNotice({ tone: 'error', key: 'AUTH_REQUIRED' });
      await markUncertain(userId, intent.date, intent.requestId).catch(() => undefined);
      setFlow({ kind: 'reconciling', intent: { ...intent, uncertain: true }, draft, status: 'unknown' });
      return;
    }
    if (outcome.kind === 'definitive' && mayReopenReview(outcome, intent)) {
      // Nothing was written and no earlier attempt is unresolved: reopen review with the same saved draft.
      try {
        await releaseIntent(userId, intent.date, intent.requestId);
        if (!isLive(alive)) return;
        setNotice({ tone: 'error', key: outcome.code, ...(outcome.reference ? { reference: outcome.reference } : {}) });
        setFlow({ kind: 'review', draft: { ...draft, consentVersion: null }, save: 'saved', replaces: null });
        if (outcome.code === 'CHALLENGE_EXPIRED' || outcome.code === 'CHALLENGE_MISMATCH' || outcome.code === 'CONSENT_REQUIRED') {
          committed.current(); // refresh the dashboard to pick up the new date or notice
        }
        return;
      } catch {
        // Could not release locally. Fall through to reconciliation, which is always safe.
      }
    }
    await markUncertain(userId, intent.date, intent.requestId).catch(() => undefined);
    if (!isLive(alive)) return;
    if (outcome.reference) setNotice({ tone: 'warn', key: 'generic', reference: outcome.reference });
    await check({ ...intent, uncertain: true }, draft, true);
  }, [userId, confirm, check]);

  const guarded = useCallback((operation: () => Promise<void>) => {
    if (inFlight.current) return;
    inFlight.current = true;
    void operation().finally(() => { inFlight.current = false; });
  }, []);

  // ---------- startup recovery: identity is already restored before this runs ----------
  // Not routed through guarded(): no user action is possible while loading, and a remount (React Strict Mode)
  // must be able to start a fresh load while the superseded one finishes and is ignored.
  useEffect(() => {
    if (today === null) return;
    const sequence = ++loadSequence.current;
    const current = () => sequence === loadSequence.current && isLive(alive);
    void (async () => {
      try {
        const [local, others, stale] = await Promise.all([
          readLocalState(userId, today), readOtherIntents(userId, today), readStaleDrafts(userId, today)
        ]);
        if (!current()) return;
        setStaleDrafts(stale);
        // Older unresolved intents: reconcile quietly. Completed or expired ones are settled.
        for (const intent of others) {
          void fetchStatus(userId, intent.date, intent.requestId, controller.current.signal).then(async result => {
            if (!result.ok || !isLive(alive)) return;
            if (result.data.status === 'completed' || result.data.status === 'expired') {
              await settle(userId, intent.date, intent.requestId).catch(() => undefined);
              if (isLive(alive)) {
                setNotice({ tone: result.data.status === 'completed' ? 'success' : 'info',
                  key: result.data.status === 'completed' ? 'historical' : 'expiredOther', date: intent.date });
                if (result.data.status === 'completed') committed.current();
              }
            }
          });
        }
        if (local.intent) {
          // A durable intent may have been sent before the reload: never resend or edit without checking.
          await markUncertain(userId, today, local.intent.requestId).catch(() => undefined);
          if (current()) await check({ ...local.intent, uncertain: true }, local.draft, true);
        } else if (local.draft) {
          setFlow({ kind: 'review', draft: local.draft, save: 'saved', replaces: null });
        } else {
          setFlow({ kind: 'idle' });
        }
      } catch {
        if (current()) {
          setNotice({ tone: 'error', key: 'saveFailed' });
          setFlow({ kind: 'idle' });
        }
      }
    })();
  }, [userId, today, check]);

  // ---------- user actions ----------

  const saveRecording = useCallback((recording: FinishedRecording, challenge: ChallengeContext, languageCode: LanguageCode, replaces: string | null) => {
    const draft: Draft = {
      schemaVersion: DRAFT_SCHEMA_VERSION,
      owner: userId,
      date: challenge.today,
      challengeId: challenge.challengeId,
      requestId: crypto.randomUUID(),
      languageCode,
      blob: recording.blob,
      mimeType: recording.mimeType,
      byteCount: recording.blob.size,
      recordedMs: recording.recordedMs,
      consentVersion: null,
      createdAt: new Date().toISOString()
    };
    setNotice(null);
    setFlow({ kind: 'review', draft, save: 'saving', replaces });
    guarded(async () => {
      try {
        await saveDraft(draft, replaces);
        if (isLive(alive)) setFlow({ kind: 'review', draft, save: 'saved', replaces: null });
      } catch {
        if (isLive(alive)) {
          setNotice({ tone: 'warn', key: 'saveFailed' });
          setFlow({ kind: 'review', draft, save: 'failed', replaces });
        }
      }
    });
  }, [userId, guarded]);

  const retrySave = useCallback(() => {
    if (flow.kind !== 'review' || flow.save !== 'failed') return;
    const { draft, replaces } = flow;
    setFlow({ kind: 'review', draft, save: 'saving', replaces });
    guarded(async () => {
      try {
        await saveDraft(draft, replaces);
        if (isLive(alive)) {
          setNotice(null);
          setFlow({ kind: 'review', draft, save: 'saved', replaces: null });
        }
      } catch {
        if (isLive(alive)) setFlow({ kind: 'review', draft, save: 'failed', replaces });
      }
    });
  }, [flow, guarded]);

  const discard = useCallback(() => {
    if (flow.kind !== 'review') return;
    const { draft, save } = flow;
    guarded(async () => {
      try {
        if (save === 'saved') await discardDraft(userId, draft.date, draft.requestId);
        if (isLive(alive)) {
          setNotice(null);
          setFlow({ kind: 'idle' });
        }
      } catch {
        if (isLive(alive)) setNotice({ tone: 'error', key: 'generic' });
      }
    });
  }, [flow, userId, guarded]);

  const submit = useCallback((consentVersion: string) => {
    if (flow.kind !== 'review' || flow.save !== 'saved') return;
    const { draft } = flow;
    setNotice(null);
    setFlow({ kind: 'busy', draft, step: 'persisting' });
    guarded(async () => {
      let intent: SubmissionIntent;
      try {
        intent = await commitIntent(userId, draft.date, draft.requestId, consentVersion);
      } catch {
        // Nothing was sent: no committed intent means no transmission.
        if (isLive(alive)) {
          setNotice({ tone: 'error', key: 'saveFailed' });
          setFlow({ kind: 'review', draft, save: 'saved', replaces: null });
        }
        return;
      }
      if (!isLive(alive)) return;
      await send({ ...draft, consentVersion }, intent);
    });
  }, [flow, userId, guarded, send]);

  const checkAgain = useCallback(() => {
    if (flow.kind !== 'reconciling' || flow.status === 'checking') return;
    const { intent, draft } = flow;
    setNotice(null);
    guarded(() => check(intent, draft, false));
  }, [flow, guarded, check]);

  useEffect(() => {
    if (flow.kind !== 'reconciling' || flow.status === 'checking') return;
    const onVisible = () => {
      if (document.visibilityState === 'visible' && navigator.onLine) checkAgain();
    };
    window.addEventListener('online', checkAgain);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('online', checkAgain);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [flow, checkAgain]);

  /** Explicit retry of the identical UUID and bytes, only under the unchanged consent version. */
  const sendAgain = useCallback((currentConsentVersion: string) => {
    if (flow.kind !== 'reconciling' || flow.status !== 'open') return;
    const { intent, draft } = flow;
    if (!mayResend(intent, draft, currentConsentVersion)) return;
    setNotice(null);
    guarded(async () => {
      // Another tab may have removed the local copy or settled the intent since this screen was drawn.
      const local = await readLocalState(userId, intent.date).catch(() => null);
      if (!isLive(alive)) return;
      if (local?.intent?.requestId === intent.requestId && mayResend(local.intent, local.draft, currentConsentVersion)) {
        await send(local.draft, local.intent);
        return;
      }
      await check(intent, local?.draft?.requestId === intent.requestId ? local.draft : null, false);
    });
  }, [flow, userId, guarded, send, check]);

  /** During uncertainty, removes the matching bytes from this device after confirmation. Status checks continue. */
  const discardCopy = useCallback(() => {
    if (flow.kind !== 'reconciling' || flow.status === 'checking' || !flow.draft) return;
    const { intent } = flow;
    guarded(async () => {
      try {
        await discardLocalCopy(userId, intent.date, intent.requestId);
        if (isLive(alive)) setFlow(current => (current.kind === 'reconciling' && current.intent.requestId === intent.requestId
          ? { ...current, draft: null } : current));
      } catch {
        if (isLive(alive)) setNotice({ tone: 'error', key: 'generic' });
      }
    });
  }, [flow, userId, guarded]);

  /** Removes an earlier-date recording that was never sent. */
  const discardStale = useCallback((draft: Draft) => {
    guarded(async () => {
      try {
        await discardDraft(userId, draft.date, draft.requestId);
        if (isLive(alive)) setStaleDrafts(current => current.filter(item => item.requestId !== draft.requestId));
      } catch {
        if (isLive(alive)) setNotice({ tone: 'error', key: 'generic' });
      }
    });
  }, [userId, guarded]);

  /** Leaves the confirmation or expiry view. Local state for that request is already settled. */
  const acknowledge = useCallback(() => {
    if (flow.kind === 'confirmed' || flow.kind === 'expired') setFlow({ kind: 'idle' });
  }, [flow]);

  return {
    flow, notice, staleDrafts, saveRecording, retrySave, discard, submit, checkAgain, sendAgain, discardCopy, discardStale, acknowledge,
    clearNotice: () => { setNotice(null); }
  };
}
