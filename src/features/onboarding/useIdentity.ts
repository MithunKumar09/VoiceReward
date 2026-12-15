'use client';

import { useEffect, useState } from 'react';
import { getBrowserClient, isBrowserAuthConfigured } from '../../lib/auth.ts';

export type IdentityState =
  | { status: 'loading' }
  | { status: 'signed_out' }
  | { status: 'ready'; userId: string }
  | { status: 'misconfigured' };

/** Auth bootstrap: restores a persisted session and owns the single auth listener. Never creates accounts. */
export function useIdentity(): IdentityState {
  const [state, setState] = useState<IdentityState>(() => (isBrowserAuthConfigured() ? { status: 'loading' } : { status: 'misconfigured' }));

  useEffect(() => {
    if (!isBrowserAuthConfigured()) return;
    const supabase = getBrowserClient();
    let active = true;
    const apply = (userId: string | null) => {
      if (!active) return;
      // Same-account token refreshes keep the identical state object, so nothing downstream resets.
      setState(current => {
        if (userId === null) return current.status === 'signed_out' ? current : { status: 'signed_out' };
        return current.status === 'ready' && current.userId === userId ? current : { status: 'ready', userId };
      });
    };
    // The listener only records the identity. It never awaits Supabase calls inside the callback.
    const { data } = supabase.auth.onAuthStateChange((_event, session) => { apply(session?.user.id ?? null); });
    void supabase.auth.getSession().then(({ data: { session } }) => { apply(session?.user.id ?? null); });
    return () => {
      active = false;
      data.subscription.unsubscribe();
    };
  }, []);

  return state;
}
