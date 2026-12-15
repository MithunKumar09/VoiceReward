'use client';

import { createContext, useContext, useMemo, type ReactNode } from 'react';
import type { LanguageCode } from '../lib/contracts.ts';
import { en, type Messages } from './en.ts';
import { kn } from './kn.ts';

/** Interface languages share the response-language codes. */
export const UI_LANGUAGES: readonly LanguageCode[] = ['en', 'kn'];
// Kannada interface text is an unreviewed draft (plan section 13). Enable it only after fluent review.
export const ENABLED_UI_LANGUAGES: readonly LanguageCode[] = ['en'];

/** Endonyms, shown untranslated so every speaker can find their language. */
export const LANGUAGE_NAMES: Readonly<Record<LanguageCode, string>> = { en: 'English', kn: 'ಕನ್ನಡ' };

const DICTIONARIES: Readonly<Record<LanguageCode, Messages>> = { en, kn };

interface I18n {
  language: LanguageCode;
  t: Messages;
}

const I18nContext = createContext<I18n>({ language: 'en', t: en });

export function I18nProvider({ language, children }: { language: LanguageCode; children: ReactNode }) {
  const effective: LanguageCode = ENABLED_UI_LANGUAGES.includes(language) ? language : 'en';
  const value = useMemo(() => ({ language: effective, t: DICTIONARIES[effective] }), [effective]);
  return <I18nContext value={value}>{children}</I18nContext>;
}

export function useMessages(): Messages {
  return useContext(I18nContext).t;
}

export function useUiLanguage(): LanguageCode {
  return useContext(I18nContext).language;
}
