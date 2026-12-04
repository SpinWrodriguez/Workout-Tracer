/* -------------------------------------------------------------------------- */
/*  The coach's view of food (2026-12-04).                                    */
/*                                                                            */
/*  There is one coach. It used to be two — a training coach here and a      */
/*  food coach on the Food screen — and asked "I'm hungry", each answered     */
/*  from half the day. Now the one coach gets a short picture of today's      */
/*  food with every question (foodContext, alongside the training context),   */
/*  and looks the rest up through three read-only tools:                      */
/*    food_log      any day's meals item by item, with activity and deficit    */
/*    food_library  the saved meals and the ingredient library                */
/*    food_trend    weekly averages, weekday vs weekend, the implied burn,     */
/*                  weight and waist                                         */
/*                                                                            */
/*  Everything is read from what the Food screens keep: the food log in       */
/*  localStorage (written on every change) and the activity that logs itself */
/*  from sessions and golf (autoActivity.js), so a number here is the number  */
/*  the Food and Progress screens show. Nothing here writes.                  */
/* -------------------------------------------------------------------------- */

import { db } from '../db/db';
import { shiftIso, todayIso, weekStart } from './format';
import { WEEKDAY_LABEL, weekdayOf } from './golf';
import { SLOTS, STORE, one, sumSlot, toArr } from '../food/constants.js';
import { normalizeData } from '../food/data.js';
import { AUTO_ACTIVITY_FROM, GOLF_KCAL, activityByDate, workoutEntries } from '../food/autoActivity.js';

const weekday = (iso: string): string => WEEKDAY_LABEL[weekdayOf(iso)];
const round = (n: number) => Math.round(n);
const round1 = (n: number) => Math.round(n * 10) / 10;
const round2 = (n: number) => Math.round(n * 100) / 100;

/** "today", "yesterday", "3 days ago", "tomorrow", "in 2 days": never left to the model. */
export function whenLabel(iso: string, today = todayIso()): string {
  const days = Math.round(
    (Date.parse(`${today}T12:00:00Z`) - Date.parse(`${iso}T12:00:00Z`)) / 86_400_000,
  );
  if (days === 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days === -1) return 'tomorrow';
  return days > 0 ? `${days} days ago` : `in ${-days} days`;
}

/* --- the food log -------------------------------------------------------- */

interface FoodItem { n: string; k: number; p: number; c: number; f: number; skip?: boolean; conf?: string }
interface Activity { n: string; k: number; auto?: string }
interface SavedFood { n: string; k: number; p: number; c: number; f: number; kind?: string; per?: string; conf?: string }
export interface FoodDoc {
  selections: Record<string, Record<string, unknown[]>>;
  checked: Record<string, Record<string, boolean>>;
  goals: { kcal: number; protein: number; carbs?: number; fat?: number; focus?: string; maintenance?: number };
  exercise?: Record<string, Activity[]>;
  weights?: { date: string; kg: number }[];
  waist?: { date: string; cm: number }[];
  markers?: { date: string; label: string }[];
  savedMeals?: SavedFood[];
}
export type ActivityByDate = Record<string, Activity[]>;

/** The food log as the Food screens hold it: written to this key on every change. */
export function readFoodDoc(): FoodDoc | undefined {
  try {
    const raw = localStorage.getItem(STORE);
    return raw ? (normalizeData(JSON.parse(raw)) as FoodDoc) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Each day's activity exactly as the Food screen lists it: what was typed, plus
 * the sessions and golf rounds that log themselves (net of resting burn).
 */
export async function readActivity(doc: FoodDoc, today = todayIso()): Promise<ActivityByDate> {
  try {
    const [acts, sessions, golf] = await Promise.all([
      db.sharedActivity.where('date').aboveOrEqual(AUTO_ACTIVITY_FROM).toArray(),
      db.session.where('date').aboveOrEqual(AUTO_ACTIVITY_FROM).toArray(),
      db.golfDay.where('date').aboveOrEqual(AUTO_ACTIVITY_FROM).toArray(),
    ]);
    return activityByDate(doc.exercise ?? {}, workoutEntries(acts, sessions), golf, today) as ActivityByDate;
  } catch {
    return activityByDate(doc.exercise ?? {}, [], [], today) as ActivityByDate;
  }
}

const burnOf = (doc: FoodDoc) => doc.goals.maintenance || 2200;

/* The day's net on the burn the scale implies (4 weeks), worked out here so
   the coach does not call a surplus "break-even" (eval, 2026-12-04). */
const scaleBurn = (doc: FoodDoc, activity: ActivityByDate) => impliedBurn(doc, activity, 28)?.impliedBurn;
const netAtScale = (burn: number, activity: number, eaten: number) => {
  const net = burn + activity - eaten;
  return `${burn} burn (what the scale implies) + ${activity} activity − ${eaten} eaten = ${Math.abs(net)} ${net >= 0 ? 'deficit' : 'surplus'}`;
};

/* The burn setting and every activity figure are estimates, and the deficit
   inherits that. Said on the number itself: a rule further up the prompt
   telling the coach so was read and not applied, so the label travels with
   the figure it qualifies. */
export const ESTIMATE_NOTE = 'an estimate: the burn setting and activity calories are estimates';
const netLine = (burn: number, activity: number, eaten: number) => {
  const net = burn + activity - eaten;
  return `${burn} burn (estimated) + ${activity} activity (estimated) − ${eaten} eaten = ${Math.abs(net)} ${net >= 0 ? 'deficit' : 'surplus'}, ${ESTIMATE_NOTE}`;
};

/** One day as eaten: totals of the slots marked eaten, every slot's items, and the activity. */
function dayOf(doc: FoodDoc, date: string, activity: ActivityByDate) {
  const sel = doc.selections[date] ?? {};
  const chk = doc.checked[date] ?? {};
  const eaten = { k: 0, p: 0, c: 0, f: 0 };
  let eyeballedKcal = 0;
  const meals: { meal: string; eaten: boolean; items: string[] }[] = [];
  for (const slot of SLOTS as { key: string; label: string }[]) {
    const items = (toArr(sel[slot.key]) as unknown[])
      .map((v) => one(v) as FoodItem | null)
      .filter((item): item is FoodItem => !!item && !item.skip);
    if (!items.length) continue;
    if (chk[slot.key]) {
      const t = sumSlot(sel[slot.key]) as { k: number; p: number; c: number; f: number };
      eaten.k += t.k; eaten.p += t.p; eaten.c += t.c; eaten.f += t.f;
      eyeballedKcal += items.filter((i) => i.conf === 'estimated').reduce((s, i) => s + (+i.k || 0), 0);
    }
    meals.push({
      meal: slot.label,
      eaten: !!chk[slot.key],
      items: items.map((i) => `${i.n} ${round(i.k)} kcal ${round(i.p)}P ${round(i.c)}C ${round(i.f)}F${i.conf === 'estimated' ? ' (eyeballed)' : ''}`),
    });
  }
  const acts = toArr(activity[date]) as Activity[];
  const activityKcal = acts.reduce((s, e) => s + (+e.k || 0), 0);
  return {
    logged: eaten.k > 0,
    eaten: { kcal: round(eaten.k), protein: round(eaten.p), carbs: round(eaten.c), fat: round(eaten.f) },
    eyeballedKcal: round(eyeballedKcal),
    meals,
    activity: acts.map((e) => ({ name: e.n, estimatedKcal: round(+e.k || 0), ...(e.auto ? { logged: 'automatically' } : {}) })),
    activityKcal,
    deficit: round(burnOf(doc) + activityKcal - eaten.k),
  };
}

/** The 7-day mean of weigh-ins ending on `iso`; null with fewer than `min`. */
function avgAround(weights: { date: string; kg: number }[], iso: string, min = 3): number | null {
  const from = shiftIso(iso, -6);
  const w = weights.filter((e) => e.date >= from && e.date <= iso);
  return w.length >= min ? w.reduce((s, e) => s + e.kg, 0) / w.length : null;
}

const sortedWeights = (doc: FoodDoc) => [...(doc.weights ?? [])].sort((a, b) => a.date.localeCompare(b.date));

/**
 * The burn that would have held their weight steady over the window, as
 * Settings → Goals works it out: Σeaten − Σactivity − Δkg×7700, over logged
 * days, with Δkg from 7-day-averaged weight. Flags water-shift events inside.
 */
export function impliedBurn(doc: FoodDoc, activity: ActivityByDate, windowDays: number) {
  const weights = sortedWeights(doc);
  if (!weights.length) return undefined;
  const end = weights[weights.length - 1]!.date;
  const start = shiftIso(end, -windowDays);
  const wEnd = avgAround(weights, end), wStart = avgAround(weights, start);
  if (wEnd == null || wStart == null) return undefined;
  let eaten = 0, ex = 0, n = 0;
  for (let i = 0; i < windowDays; i++) {
    const d = dayOf(doc, shiftIso(end, -i), activity);
    if (d.logged) { eaten += d.eaten.kcal; ex += d.activityKcal; n++; }
  }
  if (n < Math.min(14, windowDays * 0.6)) return undefined;
  const deltaKg = wEnd - wStart;
  const shifts = (doc.markers ?? []).filter((m) => m.date >= start && m.date <= end).map((m) => `${m.date}: ${m.label}`);
  return {
    impliedBurn: round((eaten - ex - deltaKg * 7700) / n),
    from: start, to: end, loggedDays: n, weightChangeKg: round2(deltaKg),
    avgEaten: round(eaten / n), avgActivity: round(ex / n),
    ...(shifts.length ? { waterShiftInWindow: shifts } : {}),
  };
}

/* --- always sent ----------------------------------------------------------- */

/**
 * Today's food, and this week's, in the shape a question about hunger, energy
 * or the cut needs first. Small on purpose: anything older is a tool call.
 */
export function foodSummary(doc: FoodDoc, activity: ActivityByDate, today = todayIso()) {
  const g = doc.goals;
  const t = dayOf(doc, today, activity);
  const monday = weekStart(today);
  const days = [];
  for (let date = monday; date <= today; date = shiftIso(date, 1)) {
    const d = dayOf(doc, date, activity);
    days.push({
      date, weekday: weekday(date), when: whenLabel(date, today),
      ...(d.logged
        ? { kcal: d.eaten.kcal, protein: d.eaten.protein, activityKcal: d.activityKcal, deficit: d.deficit, ...(date === today ? { soFar: true } : {}) }
        : { notLogged: true, ...(d.activityKcal ? { activityKcal: d.activityKcal } : {}) }),
    });
  }
  const done = days.filter((d) => 'kcal' in d && d.date !== today) as { kcal: number; protein: number; deficit: number }[];
  const avg = (key: 'kcal' | 'protein' | 'deficit') => round(done.reduce((s, d) => s + d[key], 0) / done.length);
  const waist = doc.waist ?? [];
  const lastWaist = waist[waist.length - 1];
  const waistPrev = lastWaist ? [...waist].reverse().find((w) => w.date <= shiftIso(lastWaist.date, -28)) : undefined;
  return {
    targets: { kcal: g.kcal, protein: g.protein, carbs: g.carbs, fat: g.fat, focus: g.focus },
    dailyBurnSetting: burnOf(doc),
    today: {
      eaten: t.eaten,
      leftOfTarget: { kcal: g.kcal - t.eaten.kcal, protein: g.protein - t.eaten.protein, carbs: (g.carbs ?? 0) - t.eaten.carbs, fat: (g.fat ?? 0) - t.eaten.fat },
      meals: t.meals,
      activity: t.activity,
      netSoFar: netLine(burnOf(doc), t.activityKcal, t.eaten.kcal),
      ...(scaleBurn(doc, activity) !== undefined
        ? { netAtScaleBurn: netAtScale(scaleBurn(doc, activity)!, t.activityKcal, t.eaten.kcal) }
        : {}),
    },
    thisWeek: {
      deficitIs: ESTIMATE_NOTE,
      days,
      ...(done.length
        ? {
            completeDaysAverage: {
              days: done.length, kcal: avg('kcal'), protein: avg('protein'), deficit: avg('deficit'),
              paceKgPerWeek: round2((avg('deficit') * 7) / 7700),
            },
          }
        : {}),
    },
    /* What the scale says they really burn, next to the setting every net
       figure is built on. Food answers leaned on a 423 "deficit" while the
       scale put the real burn ~300 lower (eval, 2026-12-04). */
    ...(() => {
      const w4 = impliedBurn(doc, activity, 28), w8 = impliedBurn(doc, activity, 56);
      if (!w4 && !w8) return {};
      return {
        burnCheck: {
          setting: burnOf(doc),
          ...(w4 ? { scaleImpliedOver4Weeks: w4.impliedBurn, ...(w4.waterShiftInWindow ? { waterShiftIn4WeekWindow: true } : {}) } : {}),
          ...(w8 ? { scaleImpliedOver8Weeks: w8.impliedBurn, ...(w8.waterShiftInWindow ? { waterShiftIn8WeekWindow: true } : {}) } : {}),
          meaning: 'the daily burn their logged eating, activity and weight change imply; when it is below the setting, every net and deficit figure here is that much too kind',
        },
      };
    })(),
    ...(lastWaist
      ? { waist: { cm: lastWaist.cm, on: lastWaist.date, ...(waist.length > 1 ? { previous: `${waist[waist.length - 2]!.cm} cm on ${waist[waist.length - 2]!.date}` } : {}), ...(waistPrev ? { change4wCm: round1(lastWaist.cm - waistPrev.cm) } : {}) } }
      : {}),
    golfRound: `${GOLF_KCAL} kcal for 18 holes walking, net of resting burn (the app's figure); a round is about four hours on foot`,
    waterShiftEvents: (doc.markers ?? []).map((m) => `${m.date} (${Math.round((Date.parse(today) - Date.parse(m.date)) / 604_800_000)} weeks ago): ${m.label}`),
  };
}

/** The always-sent food context; undefined on a device with no food log. */
export async function foodContext(today = todayIso()) {
  const doc = readFoodDoc();
  if (!doc) return undefined;
  return foodSummary(doc, await readActivity(doc, today), today);
}

/* --- the tools ------------------------------------------------------------- */

const asRecord = (input: unknown): Record<string, unknown> =>
  typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {};
const isIso = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
const clampInt = (v: unknown, lo: number, hi: number, dflt: number) =>
  Math.min(hi, Math.max(lo, Number.isInteger(v) ? (v as number) : dflt));

/** food_log: a day, or up to 14 ending on it, meal by meal. */
export function foodLog(input: unknown, doc: FoodDoc, activity: ActivityByDate, today = todayIso()) {
  const rec = asRecord(input);
  const end = isIso(rec.date) ? rec.date : today;
  const n = clampInt(rec.days, 1, 14, 1);
  return {
    dailyBurnSetting: burnOf(doc),
    deficitIs: ESTIMATE_NOTE,
    targets: { kcal: doc.goals.kcal, protein: doc.goals.protein },
    days: Array.from({ length: n }, (_, i) => shiftIso(end, -i)).map((date) => {
      const { logged, ...d } = dayOf(doc, date, activity);
      return { date, weekday: weekday(date), when: whenLabel(date, today), ...(logged ? d : { notLogged: true, meals: d.meals, activity: d.activity }) };
    }),
  };
}

/**
 * food_library: saved meals and ingredients, ranked by protein per 100 kcal.
 *
 * Whole by default. It used to be a name search, and asked for a snack to close
 * a protein gap the coach searched "protein" — which found the cheese and the
 * porridge with Protein in their names and missed the casein shake and the
 * yogurt, twice the protein per calorie. A query only narrows when checking
 * one food.
 */
export function foodLibrary(input: unknown, doc: FoodDoc) {
  const rec = asRecord(input);
  const words = typeof rec.query === 'string' ? rec.query.toLowerCase().split(/\s+/).filter(Boolean) : [];
  const kind = rec.kind === 'meal' || rec.kind === 'ingredient' ? rec.kind : undefined;
  const rows = (doc.savedMeals ?? [])
    .filter((m) => (kind ? (kind === 'ingredient') === (m.kind === 'ingredient') : true))
    .filter((m) => words.every((w) => m.n.toLowerCase().includes(w)))
    .map((m) => ({
      name: m.n,
      kind: m.kind === 'ingredient' ? 'ingredient' : 'meal',
      ...(m.kind === 'ingredient' ? { per: m.per || 'serving' } : {}),
      kcal: round(m.k), protein: round(m.p), carbs: round(m.c), fat: round(m.f),
      proteinPer100kcal: m.k > 0 ? round1((m.p / m.k) * 100) : 0,
      ...(m.conf === 'estimated' ? { eyeballed: true } : {}),
    }))
    .sort((a, b) => b.proteinPer100kcal - a.proteinPer100kcal || a.name.localeCompare(b.name));
  return { count: rows.length, rankedBy: 'protein per 100 kcal, most first', foods: rows.slice(0, 80) };
}

/** food_trend: the cut over weeks — averages, the weekend leak, the implied burn, weight, waist. */
export function foodTrend(input: unknown, doc: FoodDoc, activity: ActivityByDate, today = todayIso()) {
  const weeks = clampInt(asRecord(input).weeks, 1, 12, 4);
  const monday = weekStart(today);
  const weekRows = Array.from({ length: weeks }, (_, back) => {
    const from = shiftIso(monday, -7 * back);
    const rows = Array.from({ length: 7 }, (_, i) => shiftIso(from, i))
      .filter((d) => d < today)
      .map((d) => dayOf(doc, d, activity))
      .filter((d) => d.logged);
    const mean = (f: (d: (typeof rows)[number]) => number) => (rows.length ? round(rows.reduce((s, d) => s + f(d), 0) / rows.length) : undefined);
    return {
      weekStarting: `${weekday(from)} ${from}`,
      loggedDays: rows.length,
      ...(rows.length
        ? {
            avgKcal: mean((d) => d.eaten.kcal), avgProtein: mean((d) => d.eaten.protein),
            avgActivityKcal: mean((d) => d.activityKcal), avgDeficit: mean((d) => d.deficit),
            eyeballedShareOfKcal: Math.round((rows.reduce((s, d) => s + d.eyeballedKcal, 0) / Math.max(1, rows.reduce((s, d) => s + d.eaten.kcal, 0))) * 100) / 100,
          }
        : {}),
    };
  });

  // weekday vs weekend, last 28 days before today
  const wd: number[] = [], we: number[] = [];
  for (let i = 1; i <= 28; i++) {
    const date = shiftIso(today, -i);
    const d = dayOf(doc, date, activity);
    if (d.logged) ([0, 6].includes(new Date(`${date}T12:00:00`).getDay()) ? we : wd).push(d.eaten.kcal);
  }
  const mean = (a: number[]) => (a.length ? round(a.reduce((s, v) => s + v, 0) / a.length) : undefined);

  const weights = sortedWeights(doc);
  const implied = (windowDays: number) => impliedBurn(doc, activity, windowDays);

  const last = weights[weights.length - 1];
  const avg7 = last ? avgAround(weights, last.date, 1) : null;
  const prev = last ? avgAround(weights, shiftIso(last.date, -28)) : null;
  return {
    dailyBurnSetting: burnOf(doc),
    weeks: weekRows,
    last28Days: { weekdayAvgKcal: mean(wd), weekdayDays: wd.length, weekendAvgKcal: mean(we), weekendDays: we.length },
    impliedBurn: { over4Weeks: implied(28), over8Weeks: implied(56), over12Weeks: implied(84) },
    weight: last
      ? {
          latestKg: last.kg, on: last.date,
          sevenDayAvgKg: avg7 != null ? round2(avg7) : undefined,
          ratePerWeek4wKg: avg7 != null && prev != null ? round2(((avg7 - prev) / 28) * 7) : undefined,
        }
      : undefined,
    waist: (doc.waist ?? []).slice(-8),
    waterShiftEvents: (doc.markers ?? []).map((m) => `${m.date} (${Math.round((Date.parse(today) - Date.parse(m.date)) / 604_800_000)} weeks ago): ${m.label}`),
  };
}

/**
 * food_check: the day with some food added, worked out by the app.
 *
 * Told to add its suggestions up, the coach still got two of three sums wrong
 * in one answer (protein 182 for 148, a deficit 45 kcal too kind). Arithmetic
 * is the app's job, as dates are: the coach names the foods, this returns the
 * totals, and the coach quotes them.
 */
export function foodCheck(input: unknown, doc: FoodDoc, activity: ActivityByDate, today = todayIso()) {
  const rec = asRecord(input);
  const date = isIso(rec.date) ? rec.date : today;
  const list = Array.isArray(rec.foods) ? rec.foods : [];
  if (!list.length) return { error: 'food_check needs `foods`: a list of foods to add.' };
  const library = doc.savedMeals ?? [];
  const added: { name: string; per?: string; servings: number; kcal: number; protein: number; carbs: number; fat: number; from: string }[] = [];
  for (const raw of list) {
    const f = asRecord(raw);
    const servings = typeof f.servings === 'number' && f.servings > 0 ? f.servings : 1;
    const name = typeof f.name === 'string' ? f.name.trim() : '';
    const saved = library.find((m) => m.n.toLowerCase() === name.toLowerCase());
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
    if (saved) {
      added.push({ name: saved.n, ...(saved.per ? { per: saved.per } : {}), servings, kcal: saved.k * servings, protein: saved.p * servings, carbs: saved.c * servings, fat: saved.f * servings, from: 'saved library' });
    } else if (num(f.kcal) !== undefined) {
      added.push({ name: name || 'food', servings, kcal: num(f.kcal)! * servings, protein: (num(f.protein) ?? 0) * servings, carbs: (num(f.carbs) ?? 0) * servings, fat: (num(f.fat) ?? 0) * servings, from: 'your figures' });
    } else {
      return { error: `"${name}" is not in their saved library by that exact name, and no kcal was given. Use the name as food_library lists it, or give kcal, protein, carbs and fat.` };
    }
  }
  const day = dayOf(doc, date, activity);
  const g = doc.goals;
  const add = added.reduce((a, f) => ({ k: a.k + f.kcal, p: a.p + f.protein, c: a.c + f.carbs, f: a.f + f.fat }), { k: 0, p: 0, c: 0, f: 0 });
  const total = { kcal: round(day.eaten.kcal + add.k), protein: round(day.eaten.protein + add.p), carbs: round(day.eaten.carbs + add.c), fat: round(day.eaten.fat + add.f) };
  const left = (t: { kcal: number; protein: number; carbs: number; fat: number }) => ({
    kcal: g.kcal - t.kcal, protein: g.protein - t.protein, carbs: (g.carbs ?? 0) - t.carbs, fat: (g.fat ?? 0) - t.fat,
  });
  return {
    date,
    adding: added.map((f) => ({ ...f, kcal: round(f.kcal), protein: round(f.protein), carbs: round(f.carbs), fat: round(f.fat) })),
    addingTotal: { kcal: round(add.k), protein: round(add.p), carbs: round(add.c), fat: round(add.f) },
    before: { eaten: day.eaten, leftOfTarget: left(day.eaten), net: netLine(burnOf(doc), day.activityKcal, day.eaten.kcal) },
    after: {
      eaten: total, leftOfTarget: left(total), net: netLine(burnOf(doc), day.activityKcal, total.kcal),
      ...(scaleBurn(doc, activity) !== undefined ? { netAtScaleBurn: netAtScale(scaleBurn(doc, activity)!, day.activityKcal, total.kcal) } : {}),
    },
    note: 'Negative leftOfTarget means over target by that much.',
  };
}

export const FOOD_TOOL_NAMES = ['food_log', 'food_library', 'food_trend', 'food_check'] as const;

/** Runs one food tool against the food log on this device. */
export async function runFoodTool(name: string, input: unknown, today = todayIso()): Promise<unknown> {
  const doc = readFoodDoc();
  if (!doc) return { error: 'No food log on this device.' };
  if (name === 'food_library') return foodLibrary(input, doc);
  const activity = await readActivity(doc, today);
  if (name === 'food_log') return foodLog(input, doc, activity, today);
  if (name === 'food_trend') return foodTrend(input, doc, activity, today);
  if (name === 'food_check') return foodCheck(input, doc, activity, today);
  return { error: `No tool named ${name}.` };
}

/** Weigh-ins from the food log, so the coach's weight is the one Progress shows. */
export function foodWeights(): { date: string; kg: number }[] {
  return readFoodDoc()?.weights ?? [];
}
