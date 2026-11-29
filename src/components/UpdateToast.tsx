import { useState } from 'react';
import { useRegisterSW } from 'virtual:pwa-register/react';
import { tap } from '../lib/haptics';

/* -------------------------------------------------------------------------- */
/*  "Update available · tap to reload", the nutrition app's pattern.          */
/*                                                                            */
/*  The service worker used to update itself silently, which meant a deploy   */
/*  only showed up after the app was swiped away and reopened — and nothing    */
/*  said whether that had happened yet. Now a new build waits, this says so,   */
/*  and one tap swaps it in.                                                  */
/*                                                                            */
/*  An installed iPhone app can sit in memory for days without navigating, so */
/*  nothing would ever ask the server for a new build. It asks whenever the    */
/*  app comes back to the foreground, and every half hour while it is open.   */
/* -------------------------------------------------------------------------- */

const CHECK_EVERY_MS = 30 * 60_000;
/* An unfinished workout is written to disk a second after the last edit. The
   reload waits that out, so a set ticked just before tapping is not lost. */
const DRAFT_SETTLE_MS = 1_200;

export function UpdateToast() {
  const [reloading, setReloading] = useState(false);
  const {
    needRefresh: [needRefresh],
    updateServiceWorker,
  } = useRegisterSW({
    onRegisteredSW(_url, registration) {
      if (!registration) return;
      const check = () => {
        if (navigator.onLine !== false) void registration.update().catch(() => undefined);
      };
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') check();
      });
      window.setInterval(check, CHECK_EVERY_MS);
    },
  });

  if (!needRefresh) return null;

  return (
    <button
      type="button"
      disabled={reloading}
      onClick={() => {
        tap();
        setReloading(true);
        window.setTimeout(() => void updateServiceWorker(true), DRAFT_SETTLE_MS);
      }}
      className="fixed left-1/2 z-50 flex -translate-x-1/2 items-center gap-2 rounded-full bg-cta px-4 py-2.5 text-[13px] font-semibold whitespace-nowrap text-bg"
      style={{ top: 'calc(env(safe-area-inset-top, 0px) + 8px)' }}
    >
      <svg viewBox="0 0 16 16" className="size-3.5" fill="none" aria-hidden="true">
        <path
          d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 2.5v2.8h-2.8"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      {reloading ? 'Updating…' : 'Update available · tap to reload'}
    </button>
  );
}
