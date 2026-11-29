/*
 * Activity that logs itself (merged app, 2026-11-29). A finished workout and a
 * round of golf used to be typed into the Nutrition app by hand ("Gym session
 * 200", "Golf 1000"). Now the Workout half's own records add them to that day's
 * Activity:
 *   - each saved session, at the calories the Workout app already estimates
 *     from its length and your weight (shared_activity, source 'workout');
 *   - each golf day in the calendar, up to today, at GOLF_KCAL.
 *
 * Only from AUTO_ACTIVITY_FROM: earlier days already carry the hand-typed
 * entries, and adding the automatic ones would count those workouts twice and
 * rewrite past deficits. On any day, a hand-typed entry of the same kind wins
 * (a "gym" entry hides the automatic workout, a "golf" entry the automatic round).
 */
export const AUTO_ACTIVITY_FROM = '2026-11-29';
export const GOLF_KCAL = 650;
const GYM_WORDS = /\b(gym|lift|lifting|weights|workout|session|training)\b/i;
const GOLF_WORDS = /golf/i;

/** shared_activity "workout" rows + sessions → [{ date, n, k }] named after the workout. */
export function workoutEntries(activities, sessions) {
  return activities
    .filter(a => a.source === 'workout' && a.date >= AUTO_ACTIVITY_FROM)
    .map(a => {
      const s = sessions.find(x => x.date === a.date && `Workout${x.daySlot ? ` ${x.daySlot}` : ''} (est.)` === a.name);
      return { date: a.date, n: s?.daySlotName || a.name.replace(/ \(est\.\)$/, ''), k: Math.round(+a.kcal || 0) };
    });
}

/** The day's Activity: what you typed, then what logged itself (marked `auto`). */
export function activityFor(date, manual, workouts, golfDays, today) {
  const list = (manual || []).map(e => ({ ...e }));
  if (date < AUTO_ACTIVITY_FROM) return list;
  if (!list.some(e => GYM_WORDS.test(e.n || ''))) {
    workouts.filter(w => w.date === date).forEach(w => list.push({ n: w.n, k: w.k, auto: 'workout' }));
  }
  const golf = golfDays.find(g => g.date === date);
  if (golf && date <= today && !list.some(e => GOLF_WORDS.test(e.n || ''))) {
    list.push({ n: 'Golf · 18 holes', k: GOLF_KCAL, auto: 'golf' });
  }
  return list;
}

/** { date: entries } for every date with typed or automatic activity. */
export function activityByDate(manualByDate, workouts, golfDays, today) {
  const dates = new Set([
    ...Object.keys(manualByDate || {}),
    ...workouts.map(w => w.date),
    ...golfDays.filter(g => g.date >= AUTO_ACTIVITY_FROM && g.date <= today).map(g => g.date),
  ]);
  const out = {};
  for (const d of dates) {
    const list = activityFor(d, (manualByDate || {})[d], workouts, golfDays, today);
    if (list.length) out[d] = list;
  }
  return out;
}
