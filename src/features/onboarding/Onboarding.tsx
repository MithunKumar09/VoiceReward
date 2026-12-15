'use client';

import { ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import { StatusMessage } from '../../components/StatusMessage.tsx';
import { createAnonymousAccount } from '../../lib/auth.ts';
import { useMessages } from '../../locales/i18n.tsx';
import { Turnstile } from './Turnstile.tsx';

const siteKey = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? '';

/** Explicit, user-initiated anonymous sign-up behind Turnstile. Never runs automatically. */
export function Onboarding({ nonce }: { nonce: string | undefined }) {
  const t = useMessages();
  const [token, setToken] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [resetSignal, setResetSignal] = useState(0);

  if (!siteKey) return <StatusMessage tone="error">{t.onboarding.misconfigured}</StatusMessage>;

  const start = async () => {
    if (!token || busy) return;
    setBusy(true);
    setFailed(false);
    try {
      await createAnonymousAccount(token);
      // The auth listener moves the app forward. This component unmounts.
    } catch {
      setFailed(true);
      setBusy(false);
      setResetSignal(value => value + 1); // tokens are single-use
    }
  };

  return (
    <section className="card onboarding" aria-labelledby="onboarding-title">
      <div className="card-heading">
        <span className="badge-icon"><ShieldCheck size={26} aria-hidden="true" /></span>
        <h1 id="onboarding-title" className="prompt">{t.onboarding.title}</h1>
      </div>
      <p>{t.onboarding.body}</p>
      <div className="inset"><p>{t.onboarding.notice}</p></div>
      <p className="note">{t.onboarding.anonymous}</p>
      <p className="note">{t.onboarding.verify}</p>
      <Turnstile siteKey={siteKey} nonce={nonce} resetSignal={resetSignal} onToken={setToken} onError={() => { setToken(null); }} />
      {failed ? <StatusMessage tone="error">{t.onboarding.failed}</StatusMessage> : null}
      <button type="button" className="btn btn-primary" disabled={!token || busy} onClick={() => { void start(); }}>
        {busy ? t.onboarding.starting : t.onboarding.start}
      </button>
    </section>
  );
}
