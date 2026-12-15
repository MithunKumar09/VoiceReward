'use client';

import { useEffect, useRef } from 'react';

interface TurnstileApi {
  render(container: string, params: Record<string, unknown>): string | undefined;
  reset: (widgetId: string) => void;
  remove: (widgetId: string) => void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
    voiceRewardTurnstileLoaded?: () => void;
  }
}

const SCRIPT_URL = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=voiceRewardTurnstileLoaded';
const CONTAINER_ID = 'voicereward-turnstile';
let loading: Promise<TurnstileApi> | undefined;

function loadTurnstile(nonce: string | undefined): Promise<TurnstileApi> {
  loading ??= new Promise<TurnstileApi>((resolve, reject) => {
    if (window.turnstile) {
      resolve(window.turnstile);
      return;
    }
    window.voiceRewardTurnstileLoaded = () => {
      if (window.turnstile) resolve(window.turnstile);
      else reject(new Error('Turnstile unavailable'));
    };
    const script = document.createElement('script');
    if (nonce) script.nonce = nonce;
    script.src = SCRIPT_URL;
    script.async = true;
    script.onerror = () => {
      loading = undefined;
      script.remove();
      reject(new Error('Turnstile failed to load'));
    };
    document.head.appendChild(script);
  });
  return loading;
}

interface Props {
  siteKey: string;
  nonce: string | undefined;
  /** Changing this value resets the widget. Tokens are single-use. */
  resetSignal: number;
  onToken: (token: string | null) => void;
  onError: () => void;
}

/** Explicitly rendered Cloudflare Turnstile widget. The token is verified by Supabase Auth, not by this app. */
export function Turnstile({ siteKey, nonce, resetSignal, onToken, onError }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const widgetRef = useRef<string | null>(null);
  const callbacks = useRef({ onToken, onError });
  useEffect(() => {
    callbacks.current = { onToken, onError };
  });

  useEffect(() => {
    let cancelled = false;
    loadTurnstile(nonce).then(api => {
      if (cancelled || !containerRef.current) return;
      // Selector form, as documented for explicit rendering. Only one widget exists on the page.
      const id = api.render('#' + CONTAINER_ID, {
        sitekey: siteKey,
        size: 'compact',
        theme: 'dark',
        'refresh-expired': 'auto',
        callback: (token: string) => { callbacks.current.onToken(token); },
        'expired-callback': () => { callbacks.current.onToken(null); },
        'timeout-callback': () => { callbacks.current.onToken(null); },
        'error-callback': () => {
          callbacks.current.onToken(null);
          callbacks.current.onError();
        }
      });
      widgetRef.current = id ?? null;
    }, () => {
      if (!cancelled) callbacks.current.onError();
    });
    return () => {
      cancelled = true;
      const id = widgetRef.current;
      widgetRef.current = null;
      if (id !== null) window.turnstile?.remove(id);
    };
  }, [siteKey, nonce]);

  useEffect(() => {
    const id = widgetRef.current;
    if (resetSignal > 0 && id !== null) {
      callbacks.current.onToken(null);
      window.turnstile?.reset(id);
    }
  }, [resetSignal]);

  return <div ref={containerRef} id={CONTAINER_ID} className="turnstile-slot" />;
}
