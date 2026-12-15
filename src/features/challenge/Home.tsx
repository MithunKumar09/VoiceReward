'use client';

import { CalendarDays, CheckCircle2, Clock, Info, Mic, Star } from 'lucide-react';
import type { ReactNode } from 'react';
import { StatsPanel } from '../../components/StatsPanel.tsx';
import type { Dashboard, LanguageCode } from '../../lib/contracts.ts';
import { formatCalendarDate } from '../../lib/format.ts';
import { LANGUAGE_NAMES, useMessages, useUiLanguage } from '../../locales/i18n.tsx';

export type HomeAction =
  | { kind: 'start' }
  | { kind: 'resume' }
  | { kind: 'completed' }
  | { kind: 'busy'; label: string }
  | { kind: 'unavailable'; reason: string };

interface Props {
  dashboard: Dashboard;
  /** The prompt is shown in the response language; the interface language only changes labels. */
  responseLanguage: LanguageCode;
  action: HomeAction;
  statusText: string;
  onStart: () => void;
  onResume: () => void;
  /** Submission status panel and notices rendered under the challenge card. */
  children?: ReactNode;
}

export function Home({ dashboard, responseLanguage, action, statusText, onStart, onResume, children }: Props) {
  const t = useMessages();
  const uiLanguage = useUiLanguage();
  const challenge = dashboard.challenge;
  const done = action.kind === 'completed';
  return (
    <>
      <p className="date-line"><CalendarDays size={22} aria-hidden="true" />{formatCalendarDate(dashboard.today, uiLanguage)}</p>
      <StatsPanel totalXp={dashboard.totalXp} currentStreak={dashboard.currentStreak} level={dashboard.level} />
      <section className="card" aria-labelledby="challenge-title">
        <div className="card-heading">
          <span className="badge-icon"><Mic size={26} aria-hidden="true" /></span>
          <h1 id="challenge-title">{t.home.challengeTitle}</h1>
        </div>
        {challenge ? (
          <>
            <div className="inset"><p className="prompt" lang={responseLanguage}>{challenge.prompt[responseLanguage]}</p></div>
            <div className="chips">
              <span className="chip"><Clock size={18} aria-hidden="true" />{t.home.durationChip}</span>
              <span className="chip chip-reward"><Star size={18} fill="currentColor" aria-hidden="true" />{t.home.rewardChip(dashboard.xpAmount)}</span>
            </div>
            <p className="note"><Info size={20} aria-hidden="true" />{t.home.guidance(LANGUAGE_NAMES[responseLanguage])}</p>
          </>
        ) : <p>{t.home.unavailable}</p>}
        {action.kind === 'start' ? (
          <button type="button" className="btn btn-primary" onClick={onStart}><Mic size={22} aria-hidden="true" />{t.home.start}</button>
        ) : action.kind === 'resume' ? (
          <button type="button" className="btn btn-primary" onClick={onResume}>{t.home.resume}</button>
        ) : action.kind === 'completed' ? (
          <button type="button" className="btn btn-primary" disabled>{t.home.doneCta}</button>
        ) : action.kind === 'busy' ? (
          <button type="button" className="btn btn-primary" disabled>{action.label}</button>
        ) : (
          <p className="note">{action.reason}</p>
        )}
      </section>
      {children}
      <section className={done ? 'panel status-row done' : 'panel status-row'} aria-live="polite">
        <span className="status-icon"><CheckCircle2 size={24} aria-hidden="true" /></span>
        <div>
          <p className="status-label">{t.home.statusLabel}</p>
          <p className="status-value">{statusText}</p>
        </div>
      </section>
    </>
  );
}
