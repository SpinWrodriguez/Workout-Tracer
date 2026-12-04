import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../db/db';
import { seedDatabase } from '../db/seed';
import { EXERCISES } from '../db/seed/exercises';
import { addCoachMemory } from '../db/settings';
import { shiftIso, todayIso } from './format';
import { foodDigest, foodLog, trainingDigest, whenLabel } from './crossCoach';
import { runCoachTool } from './coachTools';
import { aiDayChat } from '../food/api.js';
import { buildCoachContext } from './aiCoach';

/*
 * The two coaches, told about each other (2026-12-04). Asked "I'm hungry",
 * the food coach held the target without knowing it was a heavy leg day and
 * the training coach said "eat to satisfy it" without knowing the day was
 * already over target. These pin what each is now told about the other side.
 */

const today = todayIso();
const yesterday = shiftIso(today, -1);

const foodDoc = () => ({
  selections: {
    [today]: {
      breakfast: [{ custom: true, n: 'Egg & Cheese on Toast', k: 445, p: 40, c: 16, f: 22, conf: 'estimated' }],
      lunch: ['b_lean'],
      dinner: [{ custom: true, n: 'Planned stir fry', k: 600, p: 45, c: 50, f: 20 }],
    },
    [yesterday]: { dinner: [{ custom: true, n: 'Steak', k: 700, p: 60, c: 10, f: 40 }] },
  },
  checked: {
    [today]: { breakfast: true, lunch: true },          // dinner is only planned
    [yesterday]: { dinner: true },
  },
  goals: { kcal: 1800, protein: 150, carbs: 200, fat: 60, focus: 'protein', maintenance: 2200 },
});

describe('what the training coach is told about food', () => {
  it("counts only eaten meals toward today's total and says what is left", () => {
    const d = foodDigest(today, foodDoc() as never)!;
    // 445 + 290 (b_lean); the planned 600 is not eaten
    expect(d.today.eaten.kcal).toBe(735);
    expect(d.today.eaten.protein).toBe(82);
    expect(d.today.leftOfTarget).toEqual({ kcal: 1065, protein: 68 });
    expect(d.dailyBurnSetting).toBe(2200);
    const dinner = d.today.meals.find((m) => m.meal === 'Dinner')!;
    expect(dinner.eaten).toBe(false);
    expect(d.today.meals[0]!.items[0]).toMatch(/Egg & Cheese on Toast 445 kcal 40P.*eyeballed/);
  });

  it('gives the six days before, marking the days with nothing logged', () => {
    const d = foodDigest(today, foodDoc() as never)!;
    expect(d.daysBefore).toHaveLength(6);
    expect(d.daysBefore[0]).toMatchObject({ date: yesterday, when: 'yesterday', kcal: 700, protein: 60 });
    expect(d.daysBefore[1]).toMatchObject({ notLogged: true });
  });

  it('is absent, not an error, when this device has no food log', () => {
    expect(foodDigest(today, undefined)).toBeUndefined();
  });

  it('food_log returns days item by item, capped at 14', () => {
    const out = foodLog({ date: today, days: 2 }, today, foodDoc() as never) as { days: { date: string; meals: unknown[] }[] };
    expect(out.days.map((d) => d.date)).toEqual([today, yesterday]);
    const many = foodLog({ days: 90 }, today, foodDoc() as never) as { days: unknown[] };
    expect(many.days).toHaveLength(14);
    expect(foodLog({}, today, undefined)).toEqual({ error: 'No food log on this device.' });
  });

  it("rides in the training coach's context, read from the food log on the phone", async () => {
    await db.open();
    await Promise.all(db.tables.map((table) => table.clear()));
    await seedDatabase();
    const store = new Map([['nt-v2', JSON.stringify(foodDoc())]]);
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null });
    try {
      const { payload } = await buildCoachContext(EXERCISES);
      expect(payload.food).toMatchObject({ today: { eaten: { kcal: 735 } }, targets: { kcal: 1800 } });
      const outcome = await runCoachTool('food_log', { days: 2 }, EXERCISES);
      expect(outcome.isError).toBe(false);
      expect(JSON.parse(outcome.content).days[1].date).toBe(yesterday);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('is a tool the training coach can call', async () => {
    const outcome = await runCoachTool('food_log', { days: 1 }, EXERCISES);
    // no food log in this test's storage: an error the model can read, never a throw
    expect(outcome.isError).toBe(true);
    expect(JSON.parse(outcome.content)).toEqual({ error: 'No food log on this device.' });
  });
});

describe('what the food coach is told about training', () => {
  beforeEach(async () => {
    await db.open();
    await Promise.all(db.tables.map((table) => table.clear()));
    await seedDatabase();
  });

  it("names today's session with its minutes, sets, muscles and exercises", async () => {
    const a = EXERCISES[0]!;
    const b = EXERCISES[1]!;
    await db.session.put({
      id: 's1', blockId: 'block_1', daySlot: 'A', date: today, daySlotName: 'Lower Body Heavy',
      durationMin: 59, plannedSets: { [a.id]: 3, [b.id]: 3 },
    });
    await db.setLog.bulkPut([
      { sessionId: 's1', exerciseId: a.id, setNo: 1, weightKg: 100, reps: 5 },
      { sessionId: 's1', exerciseId: a.id, setNo: 2, weightKg: 100, reps: 5 },
      { sessionId: 's1', exerciseId: b.id, setNo: 1, weightKg: 50, reps: 8 },
    ]);
    await db.session.put({ id: 's0', blockId: 'block_1', daySlot: 'B', date: shiftIso(today, -4), daySlotName: 'Upper Push' });
    await db.session.put({ id: 'old', blockId: 'block_1', daySlot: 'B', date: shiftIso(today, -9), daySlotName: 'Too old' });

    const t = await trainingDigest(today);
    expect(t.sessions.map((s) => s.workout)).toEqual(['Lower Body Heavy', 'Upper Push']);
    const s = t.sessions[0]!;
    expect(s).toMatchObject({ when: 'today', minutes: 59, setsDone: 3, setsPlanned: 6 });
    expect(s.exercises).toEqual([`${a.name} ×2`, `${b.name} ×1`]);
    expect(s.muscles.length).toBeGreaterThan(0);
    // older sessions are headlines only
    expect(t.sessions[1]!.exercises).toBeUndefined();
    expect(t.sessions[1]!.when).toBe('4 days ago');
  });

  it('includes golf either side of today and the training notes', async () => {
    await db.golfDay.put({ date: shiftIso(today, 1), status: 'planned', holes: 18 });
    await db.golfDay.put({ date: shiftIso(today, -20), status: 'played', holes: 18 });
    await addCoachMemory('Left knee sore after split squats.');
    const t = await trainingDigest(today);
    expect(t.golf).toEqual([expect.objectContaining({ when: 'tomorrow', status: 'planned', holes: 18 })]);
    expect(t.notes.map((n) => n.note)).toEqual(['Left knee sore after split squats.']);
  });

  it('reaches the food coach prompt, with a rule not to count the calories twice', async () => {
    await db.session.put({ id: 's1', blockId: 'block_1', daySlot: 'A', date: today, daySlotName: 'Lower Body Heavy', durationMin: 59 });
    const training = await trainingDigest(today);
    let system = '';
    const fetchMock = vi.fn(async (_url: string, init: { body: string }) => {
      system = JSON.parse(init.body).messages[0].content;
      return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }));
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      await aiDayChat([{ role: 'user', text: "I'm hungry" }], {
        dayName: 'Fri', hour: 20,
        goals: { kcal: 1800, protein: 150, carbs: 200, fat: 60, focus: 'protein', maintenance: 2200 },
        eaten: { k: 1900, p: 120, c: 150, f: 70 },
        exercise: [{ n: 'Lower Body Heavy', k: 300 }],
        slots: [], training,
      });
    } finally {
      vi.unstubAllGlobals();
    }
    expect(system).toContain('TRAINING, THE LAST 7 DAYS AND WHAT IS NEXT');
    expect(system).toMatch(/\(today\): Lower Body Heavy, 59 min/);
    expect(system).toMatch(/never count them twice/);
  });

  it('leaves the prompt as it was when training cannot be read', async () => {
    let system = '';
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: { body: string }) => {
      system = JSON.parse(init.body).messages[0].content;
      return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }));
    }));
    try {
      await aiDayChat([{ role: 'user', text: 'hi' }], {
        dayName: 'Fri', hour: 9, goals: { kcal: 1800, protein: 150 }, eaten: { k: 0, p: 0, c: 0, f: 0 }, slots: [], training: null,
      });
    } finally {
      vi.unstubAllGlobals();
    }
    expect(system).not.toContain('TRAINING, THE LAST 7 DAYS');
  });
});

describe('day labels', () => {
  it('spells out the day relative to today', () => {
    expect(whenLabel('2026-12-04', '2026-12-04')).toBe('today');
    expect(whenLabel('2026-12-03', '2026-12-04')).toBe('yesterday');
    expect(whenLabel('2026-12-05', '2026-12-04')).toBe('tomorrow');
    expect(whenLabel('2026-11-30', '2026-12-04')).toBe('4 days ago');
    expect(whenLabel('2026-12-07', '2026-12-04')).toBe('in 3 days');
  });
});
