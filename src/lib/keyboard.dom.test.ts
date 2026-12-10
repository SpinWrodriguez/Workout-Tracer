// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nudgeScroll, settleAfterKeyboard } from './keyboard';

/*
 * iOS leaves the fixed bars where the keyboard's top was after it closes
 * (2026-12-10). A scroll re-lays them out, so the app scrolls one pixel and
 * back once the keyboard has gone.
 */
describe('settling the page after the keyboard closes', () => {
  let scrolls: [number, number][];
  let stop: () => void;

  beforeEach(() => {
    vi.useFakeTimers();
    scrolls = [];
    Object.defineProperty(window, 'scrollY', { configurable: true, value: 300 });
    window.scrollTo = ((x: number, y: number) => void scrolls.push([x, y])) as typeof window.scrollTo;
    document.body.innerHTML = '<input id="a" /><input id="b" /><button id="c">x</button>';
    stop = settleAfterKeyboard(window, 250);
  });

  afterEach(() => {
    stop();
    vi.useRealTimers();
  });

  it('scrolls a pixel and back to where it was, after the keyboard has gone', () => {
    const a = document.getElementById('a') as HTMLInputElement;
    a.focus();
    a.blur();
    expect(scrolls).toEqual([]);
    vi.advanceTimersByTime(250);
    expect(scrolls).toEqual([
      [0, 299],
      [0, 300],
    ]);
  });

  it('leaves the page alone when focus moves to another field', () => {
    const a = document.getElementById('a') as HTMLInputElement;
    a.focus();
    (document.getElementById('b') as HTMLInputElement).focus();
    vi.advanceTimersByTime(500);
    expect(scrolls).toEqual([]);
  });

  it('ignores a blur that was never a keyboard', () => {
    const c = document.getElementById('c') as HTMLButtonElement;
    c.focus();
    c.blur();
    vi.advanceTimersByTime(500);
    expect(scrolls).toEqual([]);
  });

  it('stops watching when told to', () => {
    stop();
    const a = document.getElementById('a') as HTMLInputElement;
    a.focus();
    a.blur();
    vi.advanceTimersByTime(500);
    expect(scrolls).toEqual([]);
  });
});

describe('the nudge at the top of the page', () => {
  it('goes down a pixel, since it cannot go up', () => {
    const calls: [number, number][] = [];
    const win = {
      scrollX: 0,
      scrollY: 0,
      scrollTo: (x: number, y: number) => void calls.push([x, y]),
    } as unknown as Window;
    nudgeScroll(win);
    expect(calls).toEqual([
      [0, 1],
      [0, 0],
    ]);
  });
});
