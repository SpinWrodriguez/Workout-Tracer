// @vitest-environment jsdom

import '../test/dom';

import { screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { draw, user } from '../test/dom';
import { BottomNav, TrainSwitch } from './BottomNav';

/* What the first nav suite leaves open: Settings (no nav slot), the coach button, and each tab's own route. */
describe('the merged nav: the rest', () => {
  it('lights no tab on Settings, which lives behind Home\'s gear', () => {
    draw(<BottomNav tab="settings" onTab={vi.fn()} />);
    for (const label of ['Home', 'Food', 'Train', 'Progress']) {
      expect(screen.getByRole('button', { name: label }).getAttribute('aria-current')).toBeNull();
    }
    expect(screen.queryByRole('button', { name: 'Settings' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Program' })).toBeNull();
  });

  it('lights exactly one tab', () => {
    for (const tab of ['dashboard', 'food', 'progress', 'program'] as const) {
      const { unmount } = draw(<BottomNav tab={tab} onTab={vi.fn()} />);
      expect(screen.getAllByRole('button').filter((b) => b.getAttribute('aria-current') === 'page')).toHaveLength(1);
      unmount();
    }
  });

  it('routes Home, Food and Progress to their own tab values', async () => {
    const onTab = vi.fn();
    draw(<BottomNav tab="program" onTab={onTab} />);
    await user().click(screen.getByRole('button', { name: 'Home' }));
    await user().click(screen.getByRole('button', { name: 'Food' }));
    await user().click(screen.getByRole('button', { name: 'Progress' }));
    expect(onTab.mock.calls.map((c) => c[0])).toEqual(['dashboard', 'food', 'progress']);
  });

  it('shows the coach button only when a model can answer, and opens it', async () => {
    const { unmount } = draw(<BottomNav tab="dashboard" onTab={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'Ask about my training' })).toBeNull();
    unmount();
    const onCoach = vi.fn();
    const onTab = vi.fn();
    draw(<BottomNav tab="dashboard" onTab={onTab} onCoach={onCoach} />);
    await user().click(screen.getByRole('button', { name: 'Ask about my training' }));
    expect(onCoach).toHaveBeenCalledTimes(1);
    expect(onTab).not.toHaveBeenCalled();
  });

  it('the training switch marks only the open screen', () => {
    draw(<TrainSwitch tab="history" onTab={vi.fn()} />);
    expect(screen.getAllByRole('tab').map((t) => [t.textContent, t.getAttribute('aria-selected')])).toEqual([
      ['Program', 'false'],
      ['History', 'true'],
      ['Levels', 'false'],
    ]);
  });
});
