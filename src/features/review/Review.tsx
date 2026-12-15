'use client';

import { ArrowLeft, FileAudio, Globe, Info, Mic, Pause, Play, RotateCcw, Smartphone, Star, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { StatusMessage } from '../../components/StatusMessage.tsx';
import type { Draft } from '../../lib/drafts.ts';
import { formatClock } from '../../lib/format.ts';
import { LANGUAGE_NAMES, useMessages } from '../../locales/i18n.tsx';

interface PlayerProps {
  blob: Blob;
  recordedMs: number;
}

/** Native-backed playback of the local Blob. The object URL lives only while this player is mounted. */
function Player({ blob, recordedMs }: PlayerProps) {
  const t = useMessages();
  const audioRef = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [position, setPosition] = useState(0);
  const [duration, setDuration] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    const url = URL.createObjectURL(blob);
    audio.src = url;
    return () => {
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
      URL.revokeObjectURL(url);
    };
  }, [blob]);

  const syncDuration = (audio: HTMLAudioElement) => {
    // MediaRecorder WebM often reports Infinity until fully read; keep the capture length as provisional.
    if (Number.isFinite(audio.duration) && audio.duration > 0) setDuration(audio.duration);
  };

  const total = duration ?? recordedMs / 1000;
  const toggle = () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (audio.paused) audio.play().catch(() => { setFailed(true); });
    else audio.pause();
  };
  const seek = (value: number) => {
    const audio = audioRef.current;
    if (!audio || duration === null || audio.seekable.length === 0) return;
    audio.currentTime = Math.min(value, audio.seekable.end(audio.seekable.length - 1));
  };

  return (
    <div className="inset">
      <audio
        ref={audioRef}
        preload="metadata"
        onPlay={() => { setPlaying(true); }}
        onPause={() => { setPlaying(false); }}
        onEnded={event => {
          setPlaying(false);
          syncDuration(event.currentTarget);
        }}
        onTimeUpdate={event => { setPosition(event.currentTarget.currentTime); }}
        onLoadedMetadata={event => { syncDuration(event.currentTarget); }}
        onDurationChange={event => { syncDuration(event.currentTarget); }}
        onError={() => { setFailed(true); }}
      />
      <div className="player">
        <button type="button" className="play-button" onClick={toggle} disabled={failed} aria-label={playing ? t.review.pause : t.review.play}>
          {playing ? <Pause size={26} fill="currentColor" aria-hidden="true" /> : <Play size={26} fill="currentColor" aria-hidden="true" />}
        </button>
        <input
          type="range"
          min={0}
          max={total}
          step={0.1}
          value={Math.min(position, total)}
          disabled={failed || duration === null}
          onChange={event => { seek(Number(event.currentTarget.value)); }}
          aria-label={t.review.seek}
          aria-valuetext={`${formatClock(position * 1000)} of ${formatClock(total * 1000)}`}
        />
        <span className="player-time">{duration === null ? '~' : ''}{formatClock(total * 1000)}</span>
      </div>
      {failed ? <p className="note" style={{ marginTop: 10 }}>{t.review.playbackError}</p> : null}
      {!failed && duration === null ? <p className="note" style={{ marginTop: 10 }}>{t.review.provisional}</p> : null}
    </div>
  );
}

interface Props {
  prompt: string;
  draft: Draft;
  save: 'saving' | 'saved' | 'failed';
  busy: 'persisting' | 'sending' | null;
  /** Why submission is unavailable, if it is. */
  blockedReason: string | null;
  canReplace: boolean;
  onBack: () => void;
  onRerecord: () => void;
  onDiscard: () => void;
  onRetrySave: () => void;
  onSubmit: () => void;
  xpAmount: number;
}

export function Review(props: Props) {
  const t = useMessages();
  const { prompt, draft, save, busy, blockedReason, canReplace, xpAmount } = props;
  const [consent, setConsent] = useState(false);
  const locked = busy !== null;
  const canSubmit = consent && save === 'saved' && !locked && blockedReason === null;

  return (
    <section aria-labelledby="review-title" style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      <div className="screen-title">
        <button type="button" className="icon-button" onClick={props.onBack} disabled={locked} aria-label={t.recording.back}>
          <ArrowLeft size={22} aria-hidden="true" />
        </button>
        <h1 id="review-title">{t.review.title}</h1>
      </div>
      <div className="panel card-heading">
        <span className="badge-icon" style={{ background: '#2e3866', color: '#a9b1ff' }}><Mic size={24} aria-hidden="true" /></span>
        <div>
          <p className="status-label">{t.review.challenge}</p>
          <p className="status-value" lang={draft.languageCode}>{prompt}</p>
        </div>
      </div>

      <div className="card">
        <Player blob={draft.blob} recordedMs={draft.recordedMs} />
        <div className="inset facts">
          <span className="fact"><Globe size={20} aria-hidden="true" /><span>{t.review.language}<strong lang={draft.languageCode}>{LANGUAGE_NAMES[draft.languageCode]}</strong></span></span>
          <span className="fact"><FileAudio size={20} aria-hidden="true" /><span>{t.review.format}<strong>WebM</strong></span></span>
          <span className="fact" role="status">
            <Smartphone size={20} aria-hidden="true" />
            <span>{save === 'saved' ? t.review.saved : save === 'saving' ? t.review.saving : t.review.notSaved}</span>
          </span>
        </div>
        {save === 'failed' ? (
          <button type="button" className="btn btn-secondary" onClick={props.onRetrySave}>{t.review.retrySave}</button>
        ) : null}
        <p className="note"><Info size={20} aria-hidden="true" />{t.review.listen}</p>
        {blockedReason === null ? null : <StatusMessage tone="warn">{blockedReason}</StatusMessage>}
        <div className="btn-row">
          <button type="button" className="btn btn-secondary" onClick={props.onRerecord} disabled={locked || !canReplace || save === 'saving'}>
            <RotateCcw size={20} aria-hidden="true" />{t.review.rerecord}
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            disabled={locked || save === 'saving'}
            onClick={() => { if (window.confirm(t.review.confirmDiscard)) props.onDiscard(); }}
          >
            <Trash2 size={20} aria-hidden="true" />{t.review.discard}
          </button>
        </div>
        <label className="consent">
          <input type="checkbox" checked={consent} disabled={locked} onChange={event => { setConsent(event.currentTarget.checked); }} />
          <span>{t.review.consent}</span>
        </label>
        <button type="button" className="btn btn-primary" disabled={!canSubmit} onClick={props.onSubmit}>
          <Star size={22} aria-hidden="true" />
          {busy === null ? t.review.submit(xpAmount) : t.review.sending}
        </button>
      </div>
    </section>
  );
}
