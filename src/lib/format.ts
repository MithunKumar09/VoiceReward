import type { LanguageCode } from './contracts.ts';

const IST = 'Asia/Kolkata';
const LOCALES: Readonly<Record<LanguageCode, string>> = { en: 'en-IN', kn: 'kn-IN' };

/** "Tue, 15 Dec 2026" for an IST calendar date (YYYY-MM-DD). */
export function formatCalendarDate(date: string, language: LanguageCode = 'en'): string {
  return new Intl.DateTimeFormat(LOCALES[language], { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
    .format(new Date(date + 'T12:00:00Z'));
}

/** "Tue" for an IST calendar date (YYYY-MM-DD). */
export function formatWeekday(date: string, language: LanguageCode = 'en'): string {
  return new Intl.DateTimeFormat(LOCALES[language], { weekday: 'short', timeZone: 'UTC' }).format(new Date(date + 'T12:00:00Z'));
}

/** "15 Dec 2026, 10:24 am IST" for an instant. */
export function formatIstInstant(instant: string, language: LanguageCode = 'en'): string {
  return new Intl.DateTimeFormat(LOCALES[language], { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: IST })
    .format(new Date(instant)) + ' IST';
}

/** m:ss for a non-negative duration. */
export function formatClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

/** "13h 36m" for a remaining duration. */
export function formatRemaining(ms: number): string {
  const minutes = Math.max(0, Math.ceil(ms / 60_000));
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}
