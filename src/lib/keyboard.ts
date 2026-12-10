/* -------------------------------------------------------------------------- */
/*  Putting the bottom bars back after the iPhone keyboard closes.            */
/*                                                                            */
/*  On iOS a home-screen app can leave every `position: fixed` element where  */
/*  the keyboard's top edge was once the keyboard goes away: the nav, the     */
/*  workout bar and the coach button float mid-screen with the page carrying  */
/*  on underneath them (seen 2026-12-10, logging food mid-workout). The page  */
/*  itself is fine. Any scroll makes Safari lay the fixed layer out again,    */
/*  which is why a flick of the finger "fixes" it. This does that scroll for  */
/*  you: one pixel and straight back, too small to see.                       */
/* -------------------------------------------------------------------------- */

const FIELD = 'input, textarea, select, [contenteditable=""], [contenteditable="true"]';

function isField(el: Element | EventTarget | null): boolean {
  return el instanceof Element && el.matches(FIELD);
}

/** A one-pixel scroll and back. Away from the edge it is already at, so it moves. */
export function nudgeScroll(win: Window = window): void {
  const x = win.scrollX;
  const y = win.scrollY;
  win.scrollTo(x, y > 0 ? y - 1 : y + 1);
  win.scrollTo(x, y);
}

/**
 * Watch for the keyboard closing and nudge the page when it has.
 * Returns a function that stops watching.
 */
export function settleAfterKeyboard(win: Window = window, delayMs = 250): () => void {
  const doc = win.document;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const later = () => {
    clearTimeout(timer);
    // After the keyboard's own slide-down, or the nudge lands mid-animation.
    timer = setTimeout(() => {
      // Focus went to another field: the keyboard never closed.
      if (isField(doc.activeElement)) return;
      nudgeScroll(win);
    }, delayMs);
  };

  const onFocusOut = (e: Event) => {
    if (isField(e.target)) later();
  };

  // The keyboard can also close without a blur (the "Done" key, a swipe down).
  // The visual viewport grows back to the full window when it has.
  const vv = win.visualViewport;
  let lastHeight = vv?.height ?? 0;
  const onViewportResize = () => {
    if (!vv) return;
    const grew = vv.height > lastHeight + 100;
    lastHeight = vv.height;
    if (grew) later();
  };

  doc.addEventListener('focusout', onFocusOut);
  vv?.addEventListener('resize', onViewportResize);
  return () => {
    clearTimeout(timer);
    doc.removeEventListener('focusout', onFocusOut);
    vv?.removeEventListener('resize', onViewportResize);
  };
}
