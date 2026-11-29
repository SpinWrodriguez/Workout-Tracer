// @vitest-environment jsdom

import '../test/dom';

import { screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { draw, user } from '../test/dom';
import { BottomNav, TrainSwitch, isTrainTab } from './BottomNav';

/*
 * The merged app's nav (2026-11-29): Home · Food · (coach) · Train · Progress.
 * Train stands for three screens — Program, History, Levels — so it has to
 * light up on any of them, and the route keeps naming the specific screen.
 */
describe('the merged nav', () => {
  it('offers Home, Food, Train and Progress, and nothing else as a tab', () => {
    draw(<BottomNav tab="dashboard" onTab={vi.fn()} />);
    for (const label of ['Home', 'Food', 'Train', 'Progress']) {
      expect(screen.getByRole('button', { name: label })).toBeTruthy();
    }
    expect(screen.queryByRole('button', { name: 'Levels' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'History' })).toBeNull();
  });

  it('marks Train as current on Program, History and Levels', () => {
    for (const tab of ['program', 'history', 'levels'] as const) {
      const { unmount } = draw(<BottomNav tab={tab} onTab={vi.fn()} />);
      expect(screen.getByRole('button', { name: 'Train' }).getAttribute('aria-current')).toBe('page');
      expect(screen.getByRole('button', { name: 'Home' }).getAttribute('aria-current')).toBeNull();
      unmount();
    }
  });

  it('asks the parent to open Train, which reopens the last training screen', async () => {
    const onTab = vi.fn();
    draw(<BottomNav tab="food" onTab={onTab} />);
    expect(screen.getByRole('button', { name: 'Food' }).getAttribute('aria-current')).toBe('page');
    await user().click(screen.getByRole('button', { name: 'Train' }));
    expect(onTab).toHaveBeenCalledWith('train');
  });

  it('switches between the training screens', async () => {
    const onTab = vi.fn();
    draw(<TrainSwitch tab="program" onTab={onTab} />);
    expect(screen.getByRole('tab', { name: 'Program' }).getAttribute('aria-selected')).toBe('true');
    await user().click(screen.getByRole('tab', { name: 'Levels' }));
    expect(onTab).toHaveBeenCalledWith('levels');
  });

  it('knows which tabs are training screens', () => {
    expect(['program', 'history', 'levels'].every((t) => isTrainTab(t as never))).toBe(true);
    expect(isTrainTab('food')).toBe(false);
    expect(isTrainTab('progress')).toBe(false);
  });
});
