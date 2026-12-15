'use client';

import { Check, Clock, Star } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { Dashboard, Receipt } from '../../lib/contracts.ts';
import { formatIstInstant, formatRemaining } from '../../lib/format.ts';
import { useMessages, useUiLanguage } from '../../locales/i18n.tsx';

interface Props {
  receipt: Receipt;
  message: 'success' | 'already' | 'historical';
  /** Present only when the snapshot already includes this receipt. */
  dashboard: Dashboard | null;
  clockOffsetMs: number;
  nextResetAt: string | null;
  onHome: () => void;
}

function NextChallenge({ nextResetAt, clockOffsetMs }: { nextResetAt: string; clockOffsetMs: number }) {
  const t = useMessages();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => { setNow(Date.now()); }, 30_000);
    return () => { window.clearInterval(timer); };
  }, []);
  const remaining = Date.parse(nextResetAt) - (now + clockOffsetMs);
  return <p className="note"><Clock size={18} aria-hidden="true" />{t.confirmation.nextIn(formatRemaining(remaining))}</p>;
}

export function Confirmation({ receipt, message, dashboard, clockOffsetMs, nextResetAt, onHome }: Props) {
  const t = useMessages();
  const uiLanguage = useUiLanguage();
  return (
    <section className="card confirm" aria-labelledby="confirm-title">
      <div className="check-orb" aria-hidden="true"><Check size={56} strokeWidth={3} /></div>
      <h1 id="confirm-title" className="prompt" tabIndex={-1}>{t.confirmation.title}</h1>
      <p role="status">
        {message === 'already' ? t.confirmation.alreadyCompleted
          : message === 'historical' ? t.confirmation.historical(receipt.challengeDate)
          : t.confirmation.success}
      </p>
      <div className="inset" style={{ width: '100%', textAlign: 'left' }}>
        <p className="note" style={{ color: 'var(--ink-muted)' }}>{t.confirmation.completed}</p>
        <p style={{ fontWeight: 800, fontSize: 19 }} lang={receipt.languageCode}>{receipt.prompt[receipt.languageCode]}</p>
        <p className="note" style={{ marginTop: 6 }}>{t.confirmation.completedAt(formatIstInstant(receipt.acceptedAt, uiLanguage))}</p>
      </div>
      <p className="xp-award"><Star size={22} fill="currentColor" aria-hidden="true" />{`+${String(receipt.xpAmount)} XP`}</p>
      {dashboard ? (
        <div className="summary-grid">
          <div className="inset"><span className="note">{t.confirmation.totalXp}</span><strong>{t.stats.xpValue(dashboard.totalXp)}</strong></div>
          <div className="inset"><span className="note">{t.confirmation.currentStreak}</span><strong>{t.confirmation.days(dashboard.currentStreak)}</strong></div>
        </div>
      ) : <p className="note" role="status">{t.confirmation.refreshing}</p>}
      <p>{t.confirmation.comeBack}</p>
      {nextResetAt ? <NextChallenge nextResetAt={nextResetAt} clockOffsetMs={clockOffsetMs} /> : null}
      <button type="button" className="btn btn-primary" onClick={onHome}>{t.confirmation.home}</button>
    </section>
  );
}
