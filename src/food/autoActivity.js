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
/* 18 holes walking, net of resting burn. The daily-burn setting already covers
   resting, so only the extra counts; 650 is the figure agreed with the user. */
export const GOLF_KCAL = 650;
/* The Workout app's estimate is gross: MET × weight × time, with MET 3.5 for
   resistance training. Food's activity is what is burned ABOVE resting, which
   the daily-burn setting already includes, so one MET of it comes off. */
export const WORKOUT_MET = 3.5;
export const NET_FACTOR = (WORKOUT_MET - 1) / WORKOUT_MET;
const GYM_WORDS = /\b(gym|lift|lifting|weights|workout|training)\b/i;
const GOLF_WORDS = /golf/i;

/** shared_activity "workout" rows + sessions → [{ date, n, k }] named after the workout. */
export function workoutEntries(activities, sessions) {
  return activities
    .filter(a => a.source === 'workout' && a.date >= AUTO_ACTIVITY_FROM)
    .map(a => {
      const s = sessions.find(x => x.date === a.date && `Workout${x.daySlot ? ` ${x.daySlot}` : ''} (est.)` === a.name);
      return { date: a.date, n: s?.daySlotName || a.name.replace(/ \(est\.\)$/, ''), k: Math.round((+a.kcal || 0) * NET_FACTOR) };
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
  if (golf && golfCounts(golf, today) && !list.some(e => GOLF_WORDS.test(e.n || ''))) {
    const holes = golf.holes === 9 ? 9 : 18;
    list.push({ n: `Golf · ${holes} holes`, k: Math.round(GOLF_KCAL * holes / 18), auto: 'golf' });
  }
  return list;
}

/* A round marked played counts from that day. One only planned counts once the
   day is over: not from the morning, before it is played. A planned round that
   never happened can be removed from the golf calendar, or overridden by typing
   a golf entry for that day. */
export function golfCounts(golf, today) {
  if (golf.status === 'played') return golf.date <= today;
  return golf.date < today;
}

/** { date: entries } for every date with typed or automatic activity. */
export function activityByDate(manualByDate, workouts, golfDays, today) {
  const dates = new Set([
    ...Object.keys(manualByDate || {}),
    ...workouts.map(w => w.date),
    ...golfDays.filter(g => g.date >= AUTO_ACTIVITY_FROM && golfCounts(g, today)).map(g => g.date),
  ]);
  const out = {};
  for (const d of dates) {
    const list = activityFor(d, (manualByDate || {})[d], workouts, golfDays, today);
    if (list.length) out[d] = list;
  }
  return out;
}
