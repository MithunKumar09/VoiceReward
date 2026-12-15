'use client';

import { FileAudio, Globe, Info, Languages, Lock, Settings, ShieldCheck, Smartphone, Trash2, User } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { LanguageSelect } from '../../components/AppHeader.tsx';
import { StatusMessage } from '../../components/StatusMessage.tsx';
import { deleteAudio } from '../../lib/api.ts';
import { ENABLED_RESPONSE_LANGUAGES, type Dashboard, type LanguageCode } from '../../lib/contracts.ts';
import type { Draft } from '../../lib/drafts.ts';
import { formatCalendarDate } from '../../lib/format.ts';
import { ENABLED_UI_LANGUAGES, LANGUAGE_NAMES, UI_LANGUAGES, useMessages, useUiLanguage } from '../../locales/i18n.tsx';

// Inlined at build time. The contact is shown only when the operator configured a verified address.
const APP_VERSION = process.env.NEXT_PUBLIC_APP_VERSION ?? '';
const PRIVACY_CONTACT = process.env.NEXT_PUBLIC_PRIVACY_CONTACT ?? '';
const CONTACT_PATTERN = /^[^\s@<>()"]+@[^\s@<>()"]+\.[^\s@<>()"]+$/;

export type LocalItem =
  | { kind: 'draft'; draft: Draft; onDiscard: () => void }
  | { kind: 'pending'; date: string; onRemoveCopy: (() => void) | null }
  | { kind: 'stale'; draft: Draft; onDiscard: () => void };

interface Props {
  userId: string;
  dashboard: Dashboard;
  responseLanguage: LanguageCode;
  /** True while a recording or draft exists: its language must not change. */
  responseLocked: boolean;
  onUiLanguage: (language: LanguageCode) => void;
  onResponseLanguage: (language: LanguageCode) => void;
  localItems: LocalItem[];
  /** Called after a deletion so totals and retained recordings are reloaded. */
  onDeleted: () => void;
}

type DeletionNotice = { tone: 'success' | 'error'; text: string; reference?: string } | null;

export function Profile(props: Props) {
  const { userId, dashboard, responseLanguage, responseLocked, localItems } = props;
  const t = useMessages();
  const uiLanguage = useUiLanguage();
  const [deleting, setDeleting] = useState<string | null>(null);
  const [notice, setNotice] = useState<DeletionNotice>(null);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => { controller.current?.abort(); }, []);

  const remove = (submissionId: string, date: string) => {
    if (deleting !== null || !window.confirm(t.profile.deleteConfirm(formatCalendarDate(date, uiLanguage)))) return;
    const abort = new AbortController();
    controller.current = abort;
    setDeleting(submissionId);
    setNotice(null);
    void deleteAudio(userId, submissionId, abort.signal).then(result => {
      if (abort.signal.aborted) return;
      setDeleting(null);
      if (result.ok) {
        setNotice({ tone: 'success', text: t.profile.deleted });
        props.onDeleted();
      } else if (result.kind !== 'aborted') {
        const reference = result.kind === 'http' ? result.error?.correlationId : undefined;
        setNotice({ tone: 'error', text: t.profile.deleteFailed, ...(reference ? { reference } : {}) });
      }
    });
  };

  const someLanguagePending = UI_LANGUAGES.some(code => !ENABLED_UI_LANGUAGES.includes(code) || !ENABLED_RESPONSE_LANGUAGES.includes(code));
  const contact = CONTACT_PATTERN.test(PRIVACY_CONTACT) ? PRIVACY_CONTACT : null;

  return (
    <>
      <h1 className="page-title">{t.profile.title}</h1>

      <section className="panel account">
        <span className="avatar"><User size={36} aria-hidden="true" /></span>
        <div>
          <h2 className="account-name">{t.profile.anonymous}</h2>
          <p className="note"><Globe size={18} aria-hidden="true" />{t.profile.preferred(LANGUAGE_NAMES[uiLanguage])}</p>
          <p className="note">{t.profile.accountNote}</p>
        </div>
      </section>

      <section className="card" aria-labelledby="settings-title">
        <div className="card-heading">
          <span className="badge-icon"><Settings size={26} aria-hidden="true" /></span>
          <h2 id="settings-title">{t.profile.settings}</h2>
        </div>
        <label className="row">
          <Globe size={22} aria-hidden="true" />
          <span className="row-label">{t.language.interface}</span>
          <LanguageSelect className="row-select" label={t.language.interface} value={uiLanguage} enabled={ENABLED_UI_LANGUAGES} onChange={props.onUiLanguage} />
        </label>
        <label className="row">
          <Languages size={22} aria-hidden="true" />
          <span className="row-label">{t.language.response}</span>
          <LanguageSelect className="row-select" label={t.language.response} value={responseLanguage} enabled={ENABLED_RESPONSE_LANGUAGES}
            disabled={responseLocked} onChange={props.onResponseLanguage} />
        </label>
        {responseLocked ? <p className="note"><Lock size={18} aria-hidden="true" />{t.language.lockedForDraft}</p> : null}
        {someLanguagePending ? <p className="note"><Info size={18} aria-hidden="true" />{t.language.pendingReview}</p> : null}
        <div className="row row-static">
          <ShieldCheck size={22} aria-hidden="true" />
          <div>
            <p className="row-label">{t.profile.consentTitle}</p>
            <p className="note">{t.profile.consentBody}</p>
            <p className="note">{t.profile.consentVersion(dashboard.consentVersion)}</p>
          </div>
        </div>
      </section>

      <section className="card" aria-labelledby="privacy-title">
        <div className="card-heading">
          <span className="badge-icon"><Lock size={26} aria-hidden="true" /></span>
          <h2 id="privacy-title">{t.profile.privacy}</h2>
        </div>
        {notice ? <StatusMessage tone={notice.tone} reference={notice.reference}>{notice.text}</StatusMessage> : null}

        <h3 className="sub-title">{t.profile.uploaded}</h3>
        {dashboard.retainedRecordings.length === 0 ? <p className="note">{t.profile.noUploaded}</p> : (
          <ul className="item-list">
            {dashboard.retainedRecordings.map(recording => (
              <li key={recording.submissionId} className="row">
                <FileAudio size={22} aria-hidden="true" />
                <span className="row-label">{formatCalendarDate(recording.challengeDate, uiLanguage)}</span>
                <button type="button" className="btn btn-compact btn-danger-soft" disabled={deleting !== null}
                  aria-label={t.profile.recordingFor(formatCalendarDate(recording.challengeDate, uiLanguage)) + ': ' + t.profile.deleteAudio}
                  onClick={() => { remove(recording.submissionId, recording.challengeDate); }}>
                  <Trash2 size={18} aria-hidden="true" />
                  {deleting === recording.submissionId ? t.profile.deleting : t.profile.deleteAudio}
                </button>
              </li>
            ))}
          </ul>
        )}

        <h3 className="sub-title">{t.profile.onDevice}</h3>
        {localItems.length === 0 ? <p className="note">{t.profile.noLocal}</p> : (
          <ul className="item-list">
            {localItems.map(item => (
              <li key={item.kind === 'pending' ? 'pending-' + item.date : item.draft.requestId} className="row">
                <Smartphone size={22} aria-hidden="true" />
                <span className="row-label">
                  {item.kind === 'pending' ? t.profile.localPending(formatCalendarDate(item.date, uiLanguage))
                    : t.profile.localDraft(formatCalendarDate(item.draft.date, uiLanguage))}
                </span>
                {item.kind === 'pending' ? (item.onRemoveCopy ? (
                  <button type="button" className="btn btn-compact btn-danger-soft" onClick={item.onRemoveCopy}>{t.profile.removeCopy}</button>
                ) : null) : (
                  <button type="button" className="btn btn-compact btn-danger-soft" onClick={item.onDiscard}>{t.profile.discard}</button>
                )}
              </li>
            ))}
          </ul>
        )}
        <p className="inset note"><Info size={20} aria-hidden="true" />{t.profile.privacyNote}</p>
        {contact ? <p className="note">{t.profile.contact}: <a href={`mailto:${contact}`}>{contact}</a></p> : null}
      </section>

      {APP_VERSION ? <p className="app-version">{t.profile.version(APP_VERSION)}</p> : null}
    </>
  );
}
