import { ChevronDown, Globe } from 'lucide-react';
import type { LanguageCode } from '../lib/contracts.ts';
import { ENABLED_UI_LANGUAGES, LANGUAGE_NAMES, UI_LANGUAGES, useMessages, useUiLanguage } from '../locales/i18n.tsx';

function Waveform() {
  return (
    <svg width="34" height="34" viewBox="0 0 34 34" aria-hidden="true">
      {[[3, 12, 10], [9, 8, 18], [15, 2, 30], [21, 8, 18], [27, 11, 12]].map(([x, y, h]) => (
        <rect key={x} x={x} y={y} width="4" height={h} rx="2" fill="#818cff" />
      ))}
    </svg>
  );
}

/** Native select: keyboard and screen-reader accessible. Languages awaiting review are listed but disabled. */
export function LanguageSelect({ value, onChange, label, className, disabled = false, enabled }: {
  value: LanguageCode;
  onChange: (language: LanguageCode) => void;
  label: string;
  className?: string;
  disabled?: boolean;
  enabled: readonly LanguageCode[];
}) {
  const t = useMessages();
  return (
    <select
      className={className}
      aria-label={label}
      value={value}
      disabled={disabled}
      onChange={event => {
        const next = UI_LANGUAGES.find(code => code === event.currentTarget.value);
        if (next && enabled.includes(next)) onChange(next);
      }}
    >
      {UI_LANGUAGES.map(code => (
        <option key={code} value={code} lang={code} disabled={!enabled.includes(code)}>
          {enabled.includes(code) ? LANGUAGE_NAMES[code] : t.language.inReview(LANGUAGE_NAMES[code])}
        </option>
      ))}
    </select>
  );
}

/** Brand and interface language. Without an account the language is fixed to English. */
export function AppHeader({ onLanguageChange }: { onLanguageChange?: (language: LanguageCode) => void }) {
  const t = useMessages();
  const language = useUiLanguage();
  return (
    <header className="app-header">
      <div className="brand">
        <Waveform />
        <span>{t.brand}</span>
      </div>
      <label className="lang-chip">
        <Globe size={20} aria-hidden="true" />
        <span aria-hidden="true">{language.toUpperCase()}</span>
        <LanguageSelect
          className="lang-chip-select"
          label={t.language.interface}
          value={language}
          enabled={onLanguageChange ? ENABLED_UI_LANGUAGES : [language]}
          disabled={!onLanguageChange}
          onChange={language => { onLanguageChange?.(language); }}
        />
        <ChevronDown size={18} aria-hidden="true" />
      </label>
    </header>
  );
}
