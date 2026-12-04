/* -------------------------------------------------------------------------- */
/*  The two coaches, told about each other's half of the day (2026-12-04).    */
/*                                                                            */
/*  The food coach saw training only as a calorie line ("Lower Body Heavy     */
/*  350"); the training coach saw nothing that was eaten. Asked "I'm hungry,   */
/*  why?", each answered from half the picture: the food coach held the       */
/*  target without knowing it was a heavy leg day, the training coach said     */
/*  "eat to satisfy it" without knowing the day was already over target.      */
/*                                                                            */
/*  Each now gets a short digest of the other side, built here from the same   */
/*  stores the screens read:                                                  */
/*   - trainingDigest(): the last week of sessions (what, which muscles, how   */
/*     long), golf either side of today, what is next, and the training        */
/*     coach's saved notes. Sent with every food-coach question.              */
/*   - foodDigest(): today's meals against the targets and the six days        */
/*     before. In every training-coach context.                               */
/*   - foodLog(): any day's meals item by item, the training coach's           */
/*     food_log tool, for when the digest is not enough.                      */
/*  All read-only.                                                            */
/* -------------------------------------------------------------------------- */

import { db } from '../db/db';
import { MUSCLE_BY_ID } from '../db/seed/muscles';
import type { Exercise, MuscleId } from '../db/types';
import { readCoachMemory } from '../db/settings';
import { shiftIso, todayIso } from './format';
import { WEEKDAY_LABEL, weekdayOf } from './golf';
import { setsPerMuscle } from './volume';
import { readWeekPlan, type WeekPlan } from './weekPlan';
import { dayLabel } from './dayLabel';
import type { DaySlot } from '../db/types';
import { SLOTS, STORE, one, sumSlot, toArr } from '../food/constants.js';
import { normalizeData } from '../food/data.js';

const weekday = (iso: string): string => WEEKDAY_LABEL[weekdayOf(iso)];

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

/* --- training, for the food coach ---------------------------------------- */

function slotName(plan: WeekPlan, slot: DaySlot, byId: Map<string, Exercise>): string {
  const day = plan.all.find((d) => d.slot === slot);
  if (!day) return slot;
  return dayLabel({
    slot,
    name: day.name,
    exercises: day.entries
      .map((entry) => byId.get(entry.exerciseId))
      .filter((exercise): exercise is Exercise => exercise !== undefined),
    intensity: day.intensity,
  });
}

export interface TrainingDigest {
  today: string;
  sessions: {
    date: string;
    weekday: string;
    when: string;
    workout: string;
    minutes?: number;
    setsDone: number;
    setsPlanned?: number;
    /** Working sets per muscle, most first (a set counts 1 direct, 0.5 indirect). */
    muscles: string[];
    /** Today and yesterday only: what was done, exercise by exercise. */
    exercises?: string[];
  }[];
  golf: { date: string; weekday: string; when: string; status: string; holes?: number }[];
  /** What the plan has for today when it is not done yet, and what comes after. */
  plan?: { today?: string; next?: string };
  /** The training coach's saved notes: injuries, intentions, decisions. */
  notes: { on: string; note: string }[];
}

export async function trainingDigest(today = todayIso()): Promise<TrainingDigest> {
  const from = shiftIso(today, -6);
  const [exercises, sessions, rounds, memory, plan] = await Promise.all([
    db.exercise.toArray(),
    db.session.where('date').between(from, shiftIso(today, 1), true, false).toArray(),
    db.golfDay.where('date').between(shiftIso(today, -2), shiftIso(today, 8), true, false).toArray(),
    readCoachMemory(),
    readWeekPlan().catch(() => undefined),
  ]);
  const byId = new Map(exercises.map((exercise) => [exercise.id, exercise]));

  const rows: TrainingDigest['sessions'] = [];
  for (const session of [...sessions].sort((a, b) => b.date.localeCompare(a.date))) {
    const sets = await db.setLog.where('sessionId').equals(session.id).toArray();
    const volume = setsPerMuscle(sets, byId);
    const muscles = (Object.keys(volume) as MuscleId[])
      .filter((id) => volume[id] > 0)
      .sort((a, b) => volume[b] - volume[a])
      .slice(0, 6)
      .map((id) => `${MUSCLE_BY_ID[id]?.name ?? id} ${volume[id]}`);
    const planned = Object.values(session.plannedSets ?? {}).reduce((sum, n) => sum + n, 0);
    const recent = session.date >= shiftIso(today, -1);
    let exerciseRows: string[] | undefined;
    if (recent) {
      const counts = new Map<string, number>();
      for (const set of sets) counts.set(set.exerciseId, (counts.get(set.exerciseId) ?? 0) + 1);
      exerciseRows = [...counts].map(([id, n]) => `${byId.get(id)?.name ?? id} ×${n}`);
    }
    rows.push({
      date: session.date,
      weekday: weekday(session.date),
      when: whenLabel(session.date, today),
      workout: session.daySlotName ?? session.daySlot,
      minutes: session.durationMin,
      setsDone: sets.length,
      setsPlanned: planned > 0 ? planned : undefined,
      muscles,
      ...(exerciseRows ? { exercises: exerciseRows } : {}),
    });
  }

  const trainedToday = sessions.some((session) => session.date === today);
  const planOut: TrainingDigest['plan'] = {};
  if (plan) {
    if (plan.todaySlot && !trainedToday) planOut.today = slotName(plan, plan.todaySlot, byId);
    const next = plan.rotation?.next ? slotName(plan, plan.rotation.next, byId) : undefined;
    // the one still due today is not also "next"
    if (next && next !== planOut.today) planOut.next = next;
  }

  return {
    today: `${weekday(today)} ${today}`,
    sessions: rows,
    golf: [...rounds]
      .sort((a, b) => a.date.localeCompare(b.date))
      .map((round) => ({
        date: round.date,
        weekday: weekday(round.date),
        when: whenLabel(round.date, today),
        status: round.status,
        ...(round.holes ? { holes: round.holes } : {}),
      })),
    ...(planOut.today || planOut.next ? { plan: planOut } : {}),
    notes: memory.slice(-3).map((note) => ({ on: note.savedAt.slice(0, 10), note: note.note })),
  };
}

/* --- food, for the training coach ---------------------------------------- */

interface FoodItem { n: string; k: number; p: number; c: number; f: number; skip?: boolean; conf?: string }
interface FoodDoc {
  selections: Record<string, Record<string, unknown[]>>;
  checked: Record<string, Record<string, boolean>>;
  goals: { kcal: number; protein: number; carbs?: number; fat?: number; focus?: string; maintenance?: number };
}

/** The food log as the Food screens hold it: written to this key on every change. */
export function readFoodDoc(): FoodDoc | undefined {
  try {
    const raw = localStorage.getItem(STORE);
    return raw ? (normalizeData(JSON.parse(raw)) as FoodDoc) : undefined;
  } catch {
    return undefined;
  }
}

const round = (n: number) => Math.round(n);

/** One day as eaten: totals of the slots marked eaten, and every slot's items. */
function dayOf(doc: FoodDoc, date: string) {
  const sel = doc.selections[date] ?? {};
  const chk = doc.checked[date] ?? {};
  const eaten = { k: 0, p: 0, c: 0, f: 0 };
  const meals: { meal: string; eaten: boolean; items: string[] }[] = [];
  for (const slot of SLOTS as { key: string; label: string }[]) {
    const items = (toArr(sel[slot.key]) as unknown[])
      .map((v) => one(v) as FoodItem | null)
      .filter((item): item is FoodItem => !!item && !item.skip);
    if (!items.length) continue;
    if (chk[slot.key]) {
      const t = sumSlot(sel[slot.key]) as { k: number; p: number; c: number; f: number };
      eaten.k += t.k; eaten.p += t.p; eaten.c += t.c; eaten.f += t.f;
    }
    meals.push({
      meal: slot.label,
      eaten: !!chk[slot.key],
      items: items.map((i) => `${i.n} ${round(i.k)} kcal ${round(i.p)}P ${round(i.c)}C ${round(i.f)}F${i.conf === 'estimated' ? ' (eyeballed)' : ''}`),
    });
  }
  return {
    eaten: { kcal: round(eaten.k), protein: round(eaten.p), carbs: round(eaten.c), fat: round(eaten.f) },
    meals,
  };
}

export function foodDigest(today = todayIso(), doc = readFoodDoc()) {
  if (!doc) return undefined;
  const g = doc.goals;
  const t = dayOf(doc, today);
  const before = Array.from({ length: 6 }, (_, i) => shiftIso(today, -(i + 1))).map((date) => {
    const d = dayOf(doc, date);
    return {
      date,
      weekday: weekday(date),
      when: whenLabel(date, today),
      ...(d.meals.length ? { kcal: d.eaten.kcal, protein: d.eaten.protein } : { notLogged: true }),
    };
  });
  return {
    targets: { kcal: g.kcal, protein: g.protein, carbs: g.carbs, fat: g.fat },
    dailyBurnSetting: g.maintenance,
    today: {
      eaten: t.eaten,
      leftOfTarget: { kcal: g.kcal - t.eaten.kcal, protein: g.protein - t.eaten.protein },
      meals: t.meals,
    },
    daysBefore: before,
  };
}

/** The food_log tool: a day, or up to 14 ending on it, meal by meal. */
export function foodLog(input: unknown, today = todayIso(), doc = readFoodDoc()) {
  if (!doc) return { error: 'No food log on this device.' };
  const rec = typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {};
  const end = typeof rec.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(rec.date) ? rec.date : today;
  const days = Math.min(14, Math.max(1, Number.isInteger(rec.days) ? (rec.days as number) : 1));
  return {
    days: Array.from({ length: days }, (_, i) => shiftIso(end, -i)).map((date) => {
      const d = dayOf(doc, date);
      return { date, weekday: weekday(date), when: whenLabel(date, today), ...d };
    }),
    targets: { kcal: doc.goals.kcal, protein: doc.goals.protein },
  };
}
