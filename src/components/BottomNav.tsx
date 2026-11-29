/* -------------------------------------------------------------------------- */
/*  Bottom nav — spec §4: 5 slots, fixed, --bg with a top hairline. The centre */
/*  slot is a white circular FAB (+) that floats above the bar.                */
/* -------------------------------------------------------------------------- */

import { tap } from '../lib/haptics';
import { HapticTick } from './HapticTick';

export type Tab = 'dashboard' | 'food' | 'levels' | 'program' | 'history' | 'progress' | 'settings';

/* The four training screens live under one nav button, Train, with a switch
   between them (TrainSwitch). The tab value stays the specific screen, so every
   route that already says 'history' or 'program' keeps working. */
export const TRAIN_TABS = ['program', 'history', 'levels'] as const;
export type TrainTab = (typeof TRAIN_TABS)[number];
export const isTrainTab = (tab: Tab): tab is TrainTab => (TRAIN_TABS as readonly Tab[]).includes(tab);

type NavSlot = 'dashboard' | 'food' | 'train' | 'progress';

const ICONS: Record<NavSlot, string> = {
  dashboard: 'M3 11.5 12 4l9 7.5M6 10v10h12V10',
  food: 'M12 3c2.2 2.9 5.5 5.6 5.5 10a5.5 5.5 0 0 1-11 0c0-2.2 1.1-3.8 2.2-4.9.2 1.7 1.1 2.8 2 3.2C10.6 8.5 11.2 5.6 12 3Z',
  train: 'M3 12h2.5M18.5 12H21M6 8v8M18 8v8M8.5 9.5v5M15.5 9.5v5M8.5 12h7',
  progress: 'M3 17l5.5-5.5 3.5 3.5L21 6M15.5 6H21v5.5',
};

const LABELS: Record<NavSlot, string> = {
  dashboard: 'Home',
  food: 'Food',
  train: 'Train',
  progress: 'Progress',
};

/* Five slots, one of them the FAB — so four buttons. Settings is a gear on
   Home. Food is the Nutrition app, merged in (2026-11-29); Train holds
   Program, History and Levels; Progress is food, body and weight. */
const LEFT: NavSlot[] = ['dashboard', 'food'];
const RIGHT: NavSlot[] = ['train', 'progress'];
const slotOf = (tab: Tab): NavSlot | undefined =>
  isTrainTab(tab) ? 'train' : tab === 'settings' ? undefined : (tab as NavSlot);

function NavButton({
  tab,
  active,
  onClick,
}: {
  tab: NavSlot;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={() => {
        tap();
        onClick();
      }}
      className="relative flex flex-1 flex-col items-center gap-1 py-2"
      aria-current={active ? 'page' : undefined}
    >
      <HapticTick radius={0} />
      <svg viewBox="0 0 24 24" className="size-5.5" fill="none" aria-hidden="true">
        <path
          d={ICONS[tab]}
          stroke={active ? 'var(--color-text)' : 'var(--color-text-dim)'}
          strokeWidth="1.7"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      <span
        className={`text-[10px] font-medium ${active ? 'text-text' : 'text-text-dim'}`}
      >
        {LABELS[tab]}
      </span>
    </button>
  );
}

export function BottomNav({
  tab,
  onTab,
  onCoach,
}: {
  tab: Tab;
  /** 'train' opens the last training screen; the parent decides which. */
  onTab: (next: Tab | 'train') => void;
  /** The centre button: ask the coach from any screen. Absent when no model can answer. */
  onCoach?: () => void;
}) {
  return (
    <nav className="fixed inset-x-0 bottom-0 z-30 bg-bg pb-[env(safe-area-inset-bottom)]">
      <div className="h-px bg-border" />
      <div className="relative flex items-stretch">
        {LEFT.map((t) => (
          <NavButton key={t} tab={t} active={slotOf(tab) === t} onClick={() => onTab(t)} />
        ))}

        {/* Centre slot: keeps the grid at five, the FAB floats above the bar.
            It was Start a session, which every screen already offers where
            the workout is; the coach is the one thing wanted from any tab. */}
        <div className="w-16 shrink-0" aria-hidden="true" />
        {onCoach && (
          <button
            type="button"
            onClick={() => {
              tap();
              onCoach();
            }}
            aria-label="Ask about my training"
            className="absolute -top-6 left-1/2 flex size-14 -translate-x-1/2 items-center justify-center rounded-full bg-cta text-bg"
          >
            <svg viewBox="0 0 24 24" className="size-6" fill="none" aria-hidden="true">
              <path
                d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.4A8 8 0 1 1 21 12Z"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinejoin="round"
              />
              <path d="M9 11h6m-6 3h3.5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
            </svg>
            <HapticTick />
          </button>
        )}

        {RIGHT.map((t) => (
          <NavButton key={t} tab={t} active={slotOf(tab) === t} onClick={() => onTab(t)} />
        ))}
      </div>
    </nav>
  );
}

/* Program / History / Levels, floating above the nav while a training screen
   is open. Floating rather than in each screen's header, so the three screens
   stay exactly as they were. */
const TRAIN_LABEL: Record<TrainTab, string> = { program: 'Program', history: 'History', levels: 'Levels' };

export function TrainSwitch({
  tab,
  onTab,
  raised = false,
}: {
  tab: TrainTab;
  onTab: (next: TrainTab) => void;
  /** Sit above the "workout in progress" bar when it is showing. */
  raised?: boolean;
}) {
  return (
    <div
      className={`pointer-events-none fixed inset-x-0 z-30 flex justify-center ${
        raised ? 'bottom-[calc(env(safe-area-inset-bottom)+148px)]' : 'bottom-[calc(env(safe-area-inset-bottom)+76px)]'
      }`}
    >
      <div className="pointer-events-auto flex gap-0.5 rounded-full bg-surface-2 p-1" role="tablist" aria-label="Training screens">
        {TRAIN_TABS.map((t) => (
          <button
            key={t}
            type="button"
            role="tab"
            aria-selected={tab === t}
            onClick={() => {
              tap();
              onTab(t);
            }}
            className={`rounded-full px-3.5 py-1.5 text-[12.5px] font-semibold ${tab === t ? 'bg-cta text-bg' : 'text-text-dim'}`}
          >
            {TRAIN_LABEL[t]}
          </button>
        ))}
      </div>
    </div>
  );
}
