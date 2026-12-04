import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../db/db';
import { seedDatabase } from '../db/seed';
import { EXERCISES } from '../db/seed/exercises';
import { shiftIso, todayIso, weekStart } from './format';
import {
  foodCheck,
  foodLibrary,
  foodLog,
  foodSummary,
  foodTrend,
  readActivity,
  whenLabel,
  type ActivityByDate,
  type FoodDoc,
} from './coachFood';
import { COACH_TOOLS, runCoachTool } from './coachTools';
import { buildCoachContext } from './aiCoach';

/*
 * One coach (2026-12-04). It used to be two, and asked "I'm hungry" the food
 * coach held the target without knowing it was a heavy leg day while the
 * training coach said "eat to satisfy it" on a day already over target. The
 * one coach is told today's food with every question and looks the rest up.
 */

const today = todayIso();
const yesterday = shiftIso(today, -1);

const doc = (): FoodDoc => ({
  selections: {
    [today]: {
      breakfast: [{ custom: true, n: 'Egg & Cheese on Toast', k: 445, p: 40, c: 16, f: 22, conf: 'estimated' }],
      lunch: ['b_lean'],
      dinner: [{ custom: true, n: 'Planned stir fry', k: 600, p: 45, c: 50, f: 20 }],
    },
    [yesterday]: { dinner: [{ custom: true, n: 'Steak', k: 700, p: 60, c: 10, f: 40 }] },
  } as never,
  checked: {
    [today]: { breakfast: true, lunch: true }, // dinner is only planned
    [yesterday]: { dinner: true },
  },
  goals: { kcal: 1800, protein: 150, carbs: 200, fat: 60, focus: 'protein', maintenance: 2200 },
  exercise: { [today]: [{ n: 'Gardening', k: 250 }] },
  weights: [],
  markers: [{ date: '2026-08-31', label: 'Creatine start' }],
  savedMeals: [
    { n: 'Chobani Mango Yogurt', k: 114, p: 20, c: 7, f: 0 },
    { n: 'Casein shake', k: 108, p: 25, c: 1, f: 0 },
    { n: 'Arepa', k: 140, p: 3, c: 28, f: 2, kind: 'ingredient', per: '60 g' },
  ],
});

const activity: ActivityByDate = {
  [today]: [{ n: 'Gardening', k: 250 }, { n: 'Lower Body Heavy', k: 300, auto: 'workout' }],
};

describe('what the coach is always told about food', () => {
  it("counts only eaten meals, says what is left, and works today's net", () => {
    const s = foodSummary(doc(), activity, today);
    // 445 + 290 (b_lean); the planned 600 is not eaten
    expect(s.today.eaten.kcal).toBe(735);
    expect(s.today.leftOfTarget).toMatchObject({ kcal: 1065, protein: 68 });
    expect(s.today.meals.find((m) => m.meal === 'Dinner')!.eaten).toBe(false);
    expect(s.today.meals[0]!.items[0]).toMatch(/Egg & Cheese on Toast 445 kcal 40P.*eyeballed/);
    expect(s.today.activity).toEqual([
      { name: 'Gardening', estimatedKcal: 250 },
      { name: 'Lower Body Heavy', estimatedKcal: 300, logged: 'automatically' },
    ]);
    // the word "estimate" rides on the number itself, not only in a rule
    expect(s.today.netSoFar).toBe(
      '2200 burn (estimated) + 550 activity (estimated) − 735 eaten = 2015 deficit, an estimate: the burn setting and activity calories are estimates',
    );
    expect(s.thisWeek.deficitIs).toMatch(/estimate/);
    expect(s.waterShiftEvents[0]).toMatch(/^2026-08-31 \(\d+ weeks ago\): Creatine start$/);
  });

  it('lists every day of this week up to today, and averages only the finished ones', () => {
    const s = foodSummary(doc(), activity, today);
    expect(s.thisWeek.days[0]!.date).toBe(weekStart(today));
    expect(s.thisWeek.days.at(-1)).toMatchObject({ date: today, soFar: true });
    if (yesterday >= weekStart(today)) {
      expect(s.thisWeek.days.find((d) => d.date === yesterday)).toMatchObject({ kcal: 700, deficit: 1500 });
      expect(s.thisWeek.completeDaysAverage).toMatchObject({ days: 1, kcal: 700, deficit: 1500 });
    }
  });
});

describe('the food lookups', () => {
  it('food_log gives days meal by meal with activity and deficit, capped at 14', () => {
    const out = foodLog({ date: today, days: 2 }, doc(), activity, today);
    expect(out.days.map((d) => d.date)).toEqual([today, yesterday]);
    expect(out.days[0]).toMatchObject({ activityKcal: 550, deficit: 2015 });
    expect(out.days[1]).toMatchObject({ eaten: { kcal: 700 }, deficit: 1500 });
    expect(foodLog({ days: 90 }, doc(), activity, today).days).toHaveLength(14);
  });

  it('food_library finds saved meals and ingredients by every word, and by kind', () => {
    expect(foodLibrary({ query: 'mango yog' }, doc()).foods.map((f) => f.name)).toEqual(['Chobani Mango Yogurt']);
    const ing = foodLibrary({ kind: 'ingredient' }, doc()).foods;
    expect(ing).toEqual([{ name: 'Arepa', kind: 'ingredient', per: '60 g', kcal: 140, protein: 3, carbs: 28, fat: 2, proteinPer100kcal: 2.1 }]);
    expect(foodLibrary({}, doc()).count).toBe(3);
  });

  it('food_check works the day out with the food added, so the coach quotes sums instead of doing them', () => {
    // the assessed answer: 133 g protein eaten, a yogurt added, "182 g" claimed
    const out = foodCheck({ foods: [{ name: 'chobani mango yogurt' }] }, doc(), activity, today) as Exclude<ReturnType<typeof foodCheck>, { error: string }>;
    expect(out.adding[0]).toMatchObject({ name: 'Chobani Mango Yogurt', kcal: 114, protein: 20, from: 'saved library' });
    expect(out.before.eaten).toMatchObject({ kcal: 735, protein: 82 });
    expect(out.after.eaten).toMatchObject({ kcal: 849, protein: 102, carbs: 7 + 20 + 16, fat: 22 + 3 });
    expect(out.after.leftOfTarget).toMatchObject({ kcal: 951, protein: 48 });
    expect(out.after.net).toMatch(/^2200 burn \(estimated\) \+ 550 activity \(estimated\) − 849 eaten = 1901 deficit, an estimate/);
  });

  it('food_check takes servings and figures for food not in the library, and says over target as negative', () => {
    const out = foodCheck({
      foods: [{ name: 'Casein shake', servings: 2 }, { name: 'Toast', kcal: 1000, protein: 5, carbs: 100, fat: 10 }],
    }, doc(), activity, today) as Exclude<ReturnType<typeof foodCheck>, { error: string }>;
    expect(out.addingTotal).toEqual({ kcal: 1216, protein: 55, carbs: 102, fat: 10 });
    expect(out.after.leftOfTarget.kcal).toBe(1800 - 735 - 1216);
    expect(out.after.leftOfTarget.kcal).toBeLessThan(0);
  });

  it('food_check refuses a food it cannot price rather than guessing', () => {
    expect(foodCheck({ foods: [{ name: 'Mystery bar' }] }, doc(), activity, today)).toMatchObject({ error: expect.stringMatching(/Mystery bar/) });
    expect(foodCheck({}, doc(), activity, today)).toMatchObject({ error: expect.stringMatching(/foods/) });
  });

  it('food_library ranks the whole library by protein per calorie, so a shake beats a "Protein" porridge', () => {
    const d = doc();
    d.savedMeals!.push(
      { n: "Carman's Protein Porridge", k: 170, p: 10, c: 22, f: 3 },
      { n: 'Bega High Protein Cheese', k: 68, p: 8, c: 1, f: 4 },
    );
    const all = foodLibrary({}, d);
    expect(all.rankedBy).toMatch(/protein per 100 kcal/);
    expect(all.foods.map((f) => f.name).slice(0, 3)).toEqual(['Casein shake', 'Chobani Mango Yogurt', 'Bega High Protein Cheese']);
    expect(all.foods.at(-1)!.name).toBe('Arepa');
    // the search that missed them still narrows, ranked the same way
    expect(foodLibrary({ query: 'protein' }, d).foods.map((f) => f.name)).toEqual(['Bega High Protein Cheese', "Carman's Protein Porridge"]);
  });

  it('food_trend works the implied burn and flags a water shift inside the window', () => {
    const d = doc();
    const end = yesterday;
    // 30 logged days at 2,000 kcal, weight flat, a marker inside the 4-week window
    for (let i = 0; i < 30; i++) {
      const date = shiftIso(end, -i);
      d.selections[date] = { dinner: [{ custom: true, n: 'Food', k: 2000, p: 150, c: 200, f: 60 }] } as never;
      d.checked[date] = { dinner: true };
    }
    d.weights = Array.from({ length: 35 }, (_, i) => ({ date: shiftIso(end, -i), kg: 81 })).reverse();
    d.markers = [{ date: shiftIso(end, -10), label: 'New block' }];
    const t = foodTrend({ weeks: 2 }, d, {}, today);
    expect(t.weeks).toHaveLength(2);
    expect(t.impliedBurn.over4Weeks).toMatchObject({ impliedBurn: 2000, weightChangeKg: 0 });
    expect(t.impliedBurn.over4Weeks!.waterShiftInWindow).toEqual([`${shiftIso(end, -10)}: New block`]);
    expect(t.weight).toMatchObject({ latestKg: 81, sevenDayAvgKg: 81, ratePerWeek4wKg: 0 });
  });

  it('are offered to the coach, and answer with an error it can read when there is no food log', async () => {
    const names = COACH_TOOLS.map((t) => (t as { name: string }).name);
    expect(names).toEqual(expect.arrayContaining(['food_log', 'food_library', 'food_trend', 'food_check']));
    const outcome = await runCoachTool('food_trend', {}, EXERCISES);
    expect(outcome.isError).toBe(true);
    expect(JSON.parse(outcome.content)).toEqual({ error: 'No food log on this device.' });
  });
});

describe('reading the food log on the phone', () => {
  beforeEach(async () => {
    await db.open();
    await Promise.all(db.tables.map((table) => table.clear()));
    await seedDatabase();
  });

  it('puts food in the coach context and answers the lookups from it', async () => {
    const store = new Map([['nt-v2', JSON.stringify(doc())]]);
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null });
    try {
      const { payload } = await buildCoachContext(EXERCISES);
      expect(payload.food).toMatchObject({ today: { eaten: { kcal: 735 } }, targets: { kcal: 1800 } });
      const outcome = await runCoachTool('food_library', { query: 'casein' }, EXERCISES);
      expect(outcome.isError).toBe(false);
      expect(JSON.parse(outcome.content).foods[0].name).toBe('Casein shake');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("counts today's session as activity, as the Food screen does", async () => {
    await db.session.put({ id: 's1', blockId: 'block_1', daySlot: 'A', date: today, daySlotName: 'Lower Body Heavy', durationMin: 59 });
    await db.sharedActivity.put({ date: today, name: 'Workout A (est.)', source: 'workout', kcal: 350 } as never);
    const acts = await readActivity(doc(), today);
    expect(acts[today]).toEqual([
      { n: 'Gardening', k: 250 },
      { n: 'Lower Body Heavy', k: 250, auto: 'workout' },
    ]);
  });

  it("weighs the coach's weight from the Food side, which Progress logs to", async () => {
    const d = doc();
    d.weights = [{ date: today, kg: 80.4 }];
    const store = new Map([['nt-v2', JSON.stringify(d)]]);
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null });
    try {
      const { payload } = await buildCoachContext(EXERCISES);
      expect(payload.bodyWeight).toMatchObject({ latestKg: 80.4 });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('day labels', () => {
  it('spells out the day relative to today', () => {
    expect(whenLabel('2026-12-04', '2026-12-04')).toBe('today');
    expect(whenLabel('2026-12-03', '2026-12-04')).toBe('yesterday');
    expect(whenLabel('2026-12-05', '2026-12-04')).toBe('tomorrow');
    expect(whenLabel('2026-11-30', '2026-12-04')).toBe('4 days ago');
  });
});
