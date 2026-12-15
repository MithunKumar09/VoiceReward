// Seven-day activity states for the Progress calendar (plan section 13: completed, open today, missed).
import type { Dashboard } from '../../lib/contracts.ts';

export type DayState = 'completed' | 'open' | 'missed';

export interface Day {
  date: string;
  state: DayState;
}

/** Oldest first. Today is "open" until rewarded; earlier unrewarded days are "missed". */
export function weekDays(activity: Dashboard['activity'], today: string): Day[] {
  return [...activity]
    .sort((a, b) => a.date.localeCompare(b.date))
    .map(day => ({ date: day.date, state: day.completed ? 'completed' : day.date === today ? 'open' : 'missed' }));
}
