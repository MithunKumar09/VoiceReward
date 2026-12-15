'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchDashboard, type ApiFailure } from '../../lib/api.ts';
import type { Dashboard } from '../../lib/contracts.ts';

export type DashboardState =
  | { status: 'loading' }
  | { status: 'ready'; dashboard: Dashboard; refreshFailed: boolean; clockOffsetMs: number }
  | { status: 'error'; failure: ApiFailure };

export interface DashboardHandle {
  state: DashboardState;
  refresh: () => void;
  /** Call after a committed acceptance: invalidates earlier reads, then refreshes all progress together. */
  invalidate: () => void;
}

/**
 * Owns the dashboard snapshot for one account. Each read carries a sequence and the mutation revision at
 * issue time; only the latest read issued after the latest mutation can apply.
 */
export function useDashboard(userId: string): DashboardHandle {
  const [state, setState] = useState<DashboardState>({ status: 'loading' });
  const sequence = useRef(0);
  const revision = useRef(0);
  const controller = useRef<AbortController | null>(null);

  const refresh = useCallback(() => {
    controller.current?.abort();
    const abort = new AbortController();
    controller.current = abort;
    const issued = ++sequence.current;
    const issuedRevision = revision.current;
    const sentAt = Date.now();
    void fetchDashboard(userId, abort.signal).then(result => {
      if (issued !== sequence.current || issuedRevision !== revision.current || abort.signal.aborted) return;
      if (result.ok) {
        const receivedAt = Date.now();
        const clockOffsetMs = Date.parse(result.data.serverNow) - (sentAt + receivedAt) / 2;
        setState({ status: 'ready', dashboard: result.data, refreshFailed: false, clockOffsetMs });
      } else if (result.kind !== 'aborted') {
        // A failed refresh never discards a snapshot that is already shown.
        setState(current => (current.status === 'ready'
          ? { ...current, refreshFailed: true }
          : { status: 'error', failure: result }));
      }
    });
  }, [userId]);

  const invalidate = useCallback(() => {
    revision.current++;
    refresh();
  }, [refresh]);

  useEffect(() => {
    refresh();
    const onVisible = () => { if (document.visibilityState === 'visible') refresh(); };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', refresh);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', refresh);
      controller.current?.abort(); // an aborted read never applies
    };
  }, [refresh]);

  // Refresh just after the IST rollover so the next challenge appears without a reload.
  const nextResetAt = state.status === 'ready' ? state.dashboard.nextResetAt : null;
  const offset = state.status === 'ready' ? state.clockOffsetMs : 0;
  useEffect(() => {
    if (nextResetAt === null) return;
    const delay = Date.parse(nextResetAt) - (Date.now() + offset) + 1_500;
    if (delay > 2 ** 31 - 1) return;
    const timer = window.setTimeout(refresh, Math.max(delay, 1_000));
    return () => { window.clearTimeout(timer); };
  }, [nextResetAt, offset, refresh]);

  return { state, refresh, invalidate };
}
