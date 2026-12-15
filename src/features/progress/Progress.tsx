'use client';

import { CalendarDays, Check, Flame, Gift, Layers, Mic, Minus, Star } from 'lucide-react';
import { levelProgress, type Dashboard } from '../../lib/contracts.ts';
import { formatCalendarDate, formatWeekday } from '../../lib/format.ts';
import { useMessages, useUiLanguage } from '../../locales/i18n.tsx';
import { weekDays } from './week.ts';

interface Props {
  dashboard: Dashboard;
  onGoHome: () => void;
}

/** Progress from the same server snapshot as Home: totals, level, seven IST days and recent rewards. */
export function Progress({ dashboard, onGoHome }: Props) {
  const t = useMessages();
  const language = useUiLanguage();
  const level = levelProgress(dashboard.totalXp);
  const percent = Math.round(Math.min(100, Math.max(0, level.percent)));
  const days = weekDays(dashboard.activity, dashboard.today);
  return (
    <>
      <h1 className="page-title">{t.progress.title}</h1>
      <section className="panel stats stats-4" aria-label={t.progress.summary}>
        <div className="stat">
          <Star size={26} color="#ffc53d" fill="#ffc53d" aria-hidden="true" />
          <span className="stat-value">{dashboard.totalXp.toLocaleString('en-IN')}</span>
          <span className="stat-label">{t.progress.totalXp}</span>
        </div>
        <div className="stat">
          <Flame size={26} color="#ff8a3d" aria-hidden="true" />
          <span className="stat-value">{t.progress.days(dashboard.currentStreak)}</span>
          <span className="stat-label">{t.progress.currentStreak}</span>
        </div>
        <div className="stat">
          <CalendarDays size={26} color="#a9b1ff" aria-hidden="true" />
          <span className="stat-value">{t.progress.days(dashboard.bestStreak)}</span>
          <span className="stat-label">{t.progress.bestStreak}</span>
        </div>
        <div className="stat">
          <Layers size={26} color="#a9b1ff" aria-hidden="true" />
          <span className="stat-value">{t.progress.levelValue(dashboard.level)}</span>
          <span className="stat-label">{t.progress.level}</span>
        </div>
      </section>

      <section className="card" aria-labelledby="level-title">
        <div className="card-heading">
          <span className="badge-icon"><Layers size={26} aria-hidden="true" /></span>
          <h2 id="level-title">{t.progress.levelValue(dashboard.level)}</h2>
        </div>
        <div
          className="level-bar"
          role="progressbar"
          aria-label={t.progress.levelBar}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
          aria-valuetext={level.nextMinXp === null ? t.progress.maxLevel(dashboard.totalXp) : t.progress.xpOf(dashboard.totalXp, level.nextMinXp)}
        >
          <span style={{ width: `${String(percent)}%` }} />
        </div>
        {level.nextMinXp === null ? (
          <p className="level-meta"><strong>{t.progress.maxLevel(dashboard.totalXp)}</strong></p>
        ) : (
          <p className="level-meta">
            <strong>{t.progress.xpOf(dashboard.totalXp, level.nextMinXp)}</strong>
            <span>{t.progress.nextLevel(level.nextMinXp)}</span>
          </p>
        )}
      </section>

      <section className="panel" aria-labelledby="week-title">
        <h2 id="week-title" className="panel-title"><CalendarDays size={24} aria-hidden="true" />{t.progress.lastSevenDays}</h2>
        <ol className="week">
          {days.map(day => (
            <li key={day.date} className={`day day-${day.state}`}>
              <span className="day-name" aria-hidden="true">{formatWeekday(day.date, language)}</span>
              <span className="day-mark" aria-hidden="true">
                {day.state === 'completed' ? <Check size={22} strokeWidth={3} /> : day.state === 'missed' ? <Minus size={22} strokeWidth={3} /> : null}
              </span>
              <span className="visually-hidden">{`${formatCalendarDate(day.date, language)}: ${t.progress.dayState[day.state]}`}</span>
            </li>
          ))}
        </ol>
      </section>

      <section className="card" aria-labelledby="rewards-title">
        <div className="card-heading">
          <span className="badge-icon"><Gift size={26} aria-hidden="true" /></span>
          <h2 id="rewards-title">{t.progress.recent}</h2>
        </div>
        {dashboard.recentRewards.length === 0 ? (
          <>
            <p className="note">{t.progress.empty}</p>
            <button type="button" className="btn btn-primary" onClick={onGoHome}>{t.progress.emptyCta}</button>
          </>
        ) : (
          <ul className="reward-list">
            {dashboard.recentRewards.map(reward => (
              <li key={reward.submissionId}>
                <span className="badge-icon small"><Mic size={20} aria-hidden="true" /></span>
                <strong>{t.progress.rewardLine(reward.xpAmount)}</strong>
                <span className="reward-date">{formatCalendarDate(reward.challengeDate, language)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
