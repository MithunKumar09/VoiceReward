'use client';

import { useEffect, useRef, useState } from 'react';

/**
 * Makes the browser or Android Back button act inside the app while `active` (any view other than Home).
 * One guard history entry is pushed when the app leaves Home. Back consumes it and calls `onBack`; if the
 * app is still away from Home afterwards (for example the user kept recording), the guard is pushed again.
 * In-app navigation back to Home removes the guard so a later Back leaves the page as expected.
 * The URL never changes.
 */
export function useBackGuard(active: boolean, onBack: () => void): void {
  const armed = useRef(false);
  const ignoreNextPop = useRef(false);
  const handler = useRef(onBack);
  const [rearm, setRearm] = useState(0);

  useEffect(() => { handler.current = onBack; }, [onBack]);

  useEffect(() => {
    const onPop = () => {
      if (ignoreNextPop.current) {
        ignoreNextPop.current = false;
        return;
      }
      if (!armed.current) return;
      armed.current = false;
      handler.current();
      setRearm(value => value + 1);
    };
    window.addEventListener('popstate', onPop);
    return () => { window.removeEventListener('popstate', onPop); };
  }, []);

  useEffect(() => {
    if (active && !armed.current) {
      window.history.pushState({ voicerewardGuard: true }, '');
      armed.current = true;
    } else if (!active && armed.current) {
      armed.current = false;
      ignoreNextPop.current = true;
      window.history.back();
    }
  }, [active, rearm]);
}
