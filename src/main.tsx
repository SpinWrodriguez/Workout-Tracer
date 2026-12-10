import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { UpdateToast } from './components/UpdateToast';
import { settleAfterKeyboard } from './lib/keyboard';
import { trackScreenAngle } from './lib/portrait';
import './index.css';
import './food/food.css';

/* Held in portrait on a phone whichever way it is turned — see `#root` in
   index.css. The turn itself is CSS, so it re-renders nothing and unmounts
   nothing: a session keeps its draft, its rest timer and its scroll position
   across it. This only records which way the phone went, which is the one
   thing a media query cannot say. */
trackScreenAngle();
/* iOS can leave the nav and the workout bar mid-screen once the keyboard
   closes; a one-pixel scroll puts them back. See lib/keyboard.ts. */
settleAfterKeyboard();
createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <App />
    {/* Outside App so it shows on every screen, a workout included. */}
    <UpdateToast />
  </StrictMode>,
);
