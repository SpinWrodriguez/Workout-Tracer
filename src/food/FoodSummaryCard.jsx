import { useFood } from './FoodProvider.jsx';
import { Ring } from './components/ui.jsx';
import { T, localDateISO } from './constants.js';

/*
 * Today's food on Home: what is left of the calories and protein, in the same
 * rings the Food tab uses. Tapping it opens Food. Shows the day Food has open,
 * and says so when that is not today.
 */
export function FoodSummaryCard({ onOpen = () => {} }) {
  const { session, app } = useFood();
  if (!session && !import.meta.env.DEV) return null;
  const { eaten, goals, day } = app;
  const isToday = day === localDateISO();
  const dayName = new Date(day + 'T12:00:00').toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short' });
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label="Open Food"
      className="mb-3 flex w-full items-center gap-3 rounded-card bg-surface p-4 text-left"
    >
      <Ring value={eaten.k} goal={goals.kcal} unit="kcal" color={T.kcal} size={76} stroke={9} />
      <Ring value={eaten.p} goal={goals.protein} unit="g" color={T.protein} overColor={T.protein}
        caption={eaten.p > goals.protein ? 'over' : 'protein'} size={64} stroke={9} />
      <span className="flex min-w-0 flex-col gap-0.5 text-[12.5px] text-text-dim">
        <span className="label">{isToday ? 'Food today' : `Food · ${dayName}`}</span>
        <span><b className="text-text tabular-nums">{eaten.k.toLocaleString()}</b> / {goals.kcal.toLocaleString()} kcal</span>
        <span><b className="text-text tabular-nums">{eaten.p}</b> / {goals.protein} g protein</span>
      </span>
    </button>
  );
}
