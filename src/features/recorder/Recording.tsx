'use client';

import { ArrowLeft, Lock, Mic, Square } from 'lucide-react';
import { useEffect, useState } from 'react';
import { StatusMessage } from '../../components/StatusMessage.tsx';
import { RECORDING_LIMITS, type LanguageCode } from '../../lib/contracts.ts';
import { formatClock } from '../../lib/format.ts';
import { useMessages } from '../../locales/i18n.tsx';
import type { RecorderState } from './recorder-state.ts';

/** Isolated timer so elapsed updates never re-render the rest of the screen. */
function Elapsed({ startedAt }: { startedAt: number | null }) {
  const t = useMessages();
  const [now, setNow] = useState(() => performance.now());
  useEffect(() => {
    const timer = window.setInterval(() => { setNow(performance.now()); }, 250);
    return () => { window.clearInterval(timer); };
  }, []);
  const elapsed = startedAt === null ? 0 : Math.min(now - startedAt, RECORDING_LIMITS.maxElapsedMs);
  return (
    <>
      <p className="timer" aria-hidden="true">{formatClock(elapsed)}</p>
      {elapsed < RECORDING_LIMITS.minElapsedMs ? <p className="note">{t.recording.minimumHint}</p> : null}
    </>
  );
}

interface Props {
  prompt: string;
  /** Response language of the prompt and of the capture. */
  language: LanguageCode;
  state: RecorderState;
  onStop: () => void;
  onCancel: () => void;
  onRetry: () => void;
}

export function Recording({ prompt, language, state, onStop, onCancel, onRetry }: Props) {
  const t = useMessages();
  const live = state.phase === 'recording' && state.startedAt !== null;
  const leave = () => {
    if (state.phase === 'recording' || state.phase === 'finalizing') {
      if (!window.confirm(t.recording.confirmLeave)) return;
    }
    onCancel();
  };

  return (
    <section className="on-dark" aria-labelledby="recording-title" style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      <div className="screen-title">
        <button type="button" className="icon-button" onClick={leave} aria-label={t.recording.back}>
          <ArrowLeft size={22} aria-hidden="true" />
        </button>
        <h1 id="recording-title">{t.recording.title}</h1>
      </div>
      <div className="panel">
        <p className="status-label">{t.review.challenge}</p>
        <p className="status-value" lang={language}>{prompt}</p>
        <p className="note" style={{ marginTop: 8 }}>{t.recording.guidance}</p>
      </div>

      {state.phase === 'failed' ? (
        <>
          <StatusMessage tone="error">{t.recording.failures[state.reason]}</StatusMessage>
          <button type="button" className="btn btn-primary" onClick={onRetry}>{t.recording.retry}</button>
          <button type="button" className="btn btn-dark" onClick={onCancel}>{t.recording.cancel}</button>
        </>
      ) : (
        <div className="recorder">
          <div className={live ? 'mic-orb live' : 'mic-orb'} aria-hidden="true"><Mic size={64} /></div>
          <p className="rec-badge" role="status">
            {live ? <span className="rec-dot" aria-hidden="true" /> : null}
            {state.phase === 'permission' ? t.recording.preparing
              : state.phase === 'finalizing' ? t.recording.finishing
              : t.recording.recording}
          </p>
          {state.phase === 'recording' ? <Elapsed startedAt={state.startedAt} /> : null}
          {state.phase === 'permission' ? (
            <button type="button" className="btn btn-dark" onClick={onCancel}>{t.recording.cancel}</button>
          ) : (
            <button type="button" className="btn btn-stop" onClick={onStop} disabled={!live}>
              <Square size={20} fill="currentColor" aria-hidden="true" />
              {t.recording.stop}
            </button>
          )}
          <p className="note"><Lock size={18} aria-hidden="true" />{t.recording.privacy}</p>
        </div>
      )}
    </section>
  );
}
