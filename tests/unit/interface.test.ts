import { test } from 'node:test';
import assert from 'node:assert/strict';
import { en } from '../../src/locales/en.ts';
import { kn } from '../../src/locales/kn.ts';
import { weekDays } from '../../src/features/progress/week.ts';
import { readPreferences, writePreferences } from '../../src/lib/preferences.ts';
import { levelProgress } from '../../src/lib/contracts.ts';
import { formatWeekday } from '../../src/lib/format.ts';

type Tree = Readonly<Record<string, unknown>>;

/** Walks both dictionaries in parallel and reports structural differences. */
function compare(reference: Tree, other: Tree, path: string, problems: string[]): void {
  for (const key of new Set([...Object.keys(reference), ...Object.keys(other)])) {
    const a = reference[key];
    const b = other[key];
    const at = path ? `${path}.${key}` : key;
    if (b === undefined || a === undefined) problems.push(`missing ${at}`);
    else if (typeof a !== typeof b) problems.push(`type ${at}`);
    else if (typeof a === 'function' && typeof b === 'function') {
      if (a.length !== b.length) problems.push(`arity ${at}`);
      const args = Array.from({ length: a.length }, (_, i) => (i === 0 ? 'X1' : 'X2'));
      const out: unknown = (b as (...values: string[]) => unknown)(...args);
      if (typeof out !== 'string' || out.trim() === '') problems.push(`empty ${at}`);
      // Every interpolated value must appear in the translation as well.
      for (const value of args) if (typeof out === 'string' && !out.includes(value) && !/^\d/.test(value)) problems.push(`drops argument ${at}`);
    } else if (typeof a === 'string' && typeof b === 'string') {
      if (b.trim() === '') problems.push(`empty ${at}`);
    } else if (typeof a === 'object' && a !== null && typeof b === 'object' && b !== null) {
      compare(a as Tree, b as Tree, at, problems);
    }
  }
}

test('the Kannada draft has every English key, the same arity and keeps every interpolated value', () => {
  const problems: string[] = [];
  compare(en, kn, '', problems);
  // Number-formatting messages must still produce grouped numbers.
  assert.equal(kn.progress.xpOf(800, 1500), '800 / 1,500 XP');
  assert.equal(kn.review.submit(100).includes('100'), true);
  assert.deepEqual(problems, []);
});

test('English keeps the reference product strings', () => {
  assert.equal(en.confirmation.alreadyCompleted, 'Today’s challenge was already completed. Your 100 XP is confirmed.');
  assert.equal(en.progress.xpOf(800, 1500), '800 / 1,500 XP');
  assert.equal(en.progress.nextLevel(1500), 'Next level: 1,500 XP');
  assert.equal(en.progress.days(1), '1 day');
  assert.equal(en.progress.days(3), '3 days');
});

test('seven-day states: rewarded days are completed, today is open until rewarded, earlier gaps are missed', () => {
  const activity = ['2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13', '2026-12-14', '2026-12-15']
    .map((date, i) => ({ date, completed: [true, true, true, false, true, true, false][i] ?? false }));
  const days = weekDays([...activity].reverse(), '2026-12-15');
  assert.deepEqual(days.map(day => day.state), ['completed', 'completed', 'completed', 'missed', 'completed', 'completed', 'open']);
  assert.equal(days[0]?.date, '2026-12-09', 'oldest first regardless of input order');
  const rewardedToday = weekDays(activity.map(day => (day.date === '2026-12-15' ? { ...day, completed: true } : day)), '2026-12-15');
  assert.equal(rewardedToday.at(-1)?.state, 'completed', 'a rewarded today is marked complete');
  // 15 Dec 2026 is a Tuesday in IST.
  assert.equal(formatWeekday('2026-12-15'), 'Tue');
});

test('level bar is threshold-relative', () => {
  assert.deepEqual(levelProgress(800), { level: 3, minXp: 700, nextMinXp: 1500, percent: 12.5 });
  assert.deepEqual(levelProgress(0), { level: 1, minXp: 0, nextMinXp: 300, percent: 0 });
  assert.deepEqual(levelProgress(3100), { level: 5, minXp: 3000, nextMinXp: null, percent: 100 });
});

test('preferences are per account, validated, and fall back to English', () => {
  const store = new Map<string, string>();
  const fake = {
    localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => { store.set(key, value); }
    }
  };
  Object.defineProperty(globalThis, 'window', { value: fake, configurable: true });
  try {
    assert.deepEqual(readPreferences('a', ['en']), { uiLanguage: 'en', responseLanguage: 'en' });
    assert.equal(writePreferences('a', { uiLanguage: 'en', responseLanguage: 'en' }), true);
    store.set('voicereward:preferences:b', JSON.stringify({ uiLanguage: 'kn', responseLanguage: 'kn' }));
    assert.deepEqual(readPreferences('b', ['en']), { uiLanguage: 'en', responseLanguage: 'en' }, 'unreviewed Kannada stays disabled');
    assert.deepEqual(readPreferences('b', ['en', 'kn']).uiLanguage, 'kn', 'enabled after review');
    store.set('voicereward:preferences:c', '{not json');
    assert.deepEqual(readPreferences('c', ['en']), { uiLanguage: 'en', responseLanguage: 'en' });
    store.set('voicereward:preferences:d', JSON.stringify({ uiLanguage: 'fr' }));
    assert.equal(readPreferences('d', ['en']).uiLanguage, 'en');
    fake.localStorage.setItem = () => { throw new Error('QuotaExceededError'); };
    assert.equal(writePreferences('a', { uiLanguage: 'en', responseLanguage: 'en' }), false, 'storage refusal is reported, not thrown');
  } finally {
    Reflect.deleteProperty(globalThis, 'window');
  }
});
