// Per-account interface and response language, stored only in this browser (plan section 13).
import { ENABLED_RESPONSE_LANGUAGES, isLanguageCode, type LanguageCode } from './contracts.ts';

export interface Preferences {
  uiLanguage: LanguageCode;
  responseLanguage: LanguageCode;
}

export const DEFAULT_PREFERENCES: Preferences = { uiLanguage: 'en', responseLanguage: 'en' };

const key = (userId: string) => `voicereward:preferences:${userId}`;

/** Reads stored preferences. Unknown or malformed values fall back to English; storage errors are not fatal. */
export function readPreferences(userId: string, enabledUi: readonly LanguageCode[]): Preferences {
  let stored: unknown;
  try {
    const raw = window.localStorage.getItem(key(userId));
    stored = raw === null ? null : JSON.parse(raw);
  } catch {
    stored = null;
  }
  const record = typeof stored === 'object' && stored !== null ? stored as Record<string, unknown> : {};
  const ui = record.uiLanguage;
  const response = record.responseLanguage;
  return {
    uiLanguage: isLanguageCode(ui) && enabledUi.includes(ui) ? ui : DEFAULT_PREFERENCES.uiLanguage,
    responseLanguage: isLanguageCode(response) && ENABLED_RESPONSE_LANGUAGES.includes(response)
      ? response : DEFAULT_PREFERENCES.responseLanguage
  };
}

/** Returns false when the browser refuses storage; the choice then lasts for this page only. */
export function writePreferences(userId: string, preferences: Preferences): boolean {
  try {
    window.localStorage.setItem(key(userId), JSON.stringify(preferences));
    return true;
  } catch {
    return false;
  }
}
