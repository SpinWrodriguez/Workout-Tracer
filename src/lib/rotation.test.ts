import { describe, expect, it } from 'vitest';
import { EXERCISES } from '../db/seed/exercises';
import type { BlockExercise, DaySlot } from '../db/types';
import { shiftIso } from './format';
import { CATCH_UP_WEEKS, catchUpsIn, forecastWeek, nextAfter, nextFrom, offerFor, pencilDays, planBalance, queueFrom, rotationEnd, rotationWeekOf, type Rotation } from './rotation';

const byId = new Map(EXERCISES.map((e) => [e.id, e]));
const MON = '2026-10-12';
const week = Array.from({ length: 7 }, (_, i) => shiftIso(MON, i));
const SAT = shiftIso(MON, 5);
const row = (slot: DaySlot, exerciseId: string): BlockExercise => ({
  blockId: 'b', exerciseId, daySlot: slot, targetSets: 3, repRangeLow: 8, repRangeHigh: 12, order: 0,
});
// A squat + RDL (grip, spine), B pulldown (grip), C bench + lateral raise (golf-safe), D lunge (golf-safe).
const entries = [
  row('A', 'bb_back_squat'), row('A', 'bb_rdl'),
  row('B', 'cb_lat_pulldown'),
  row('C', 'bb_bench_press'), row('C', 'cb_lateral_raise'),
  row('D', 'kb_reverse_lunge'),
];
const plan: Rotation = { order: ['A', 'B', 'C', 'D'], trainingDays: [1, 3, 5], start: MON, weeks: 8 };
const golf = [{ date: SAT }];
const input = (over: Partial<Parameters<typeof forecastWeek>[0]> = {}) => ({
  rotation: plan, weekDates: week, sessions: [], dates: {}, entries, exercisesById: byId, golf, today: MON, ...over,
});

describe('the order', () => {
  it('starts at the first and goes round', () => {
    expect(nextAfter(plan, undefined)).toBe('A');
    expect(nextAfter(plan, 'A')).toBe('B');
    expect(nextAfter(plan, 'D')).toBe('A');
  });

  it('is what follows the last workout logged since the plan began, skipping ones outside the order', () => {
    const sessions = [{ date: MON, slot: 'A' as DaySlot }, { date: shiftIso(MON, 2), slot: 'X' as DaySlot }];
    expect(nextFrom(plan, sessions, shiftIso(MON, 3))).toBe('B');
    // From before the session, the first.
    expect(nextFrom(plan, sessions, MON)).toBe('A');
    // Sessions before the plan started are the old block's business.
    expect(nextFrom(plan, [{ date: '2026-10-01', slot: 'C' as DaySlot }], MON)).toBe('A');
  });

  it('goes once round from any point', () => {
    expect(queueFrom(plan, 'A')).toEqual(['A', 'B', 'C', 'D']);
    expect(queueFrom(plan, 'C')).toEqual(['C', 'D', 'A', 'B']);
  });
});

describe('the week', () => {
  it('forecasts the usual days from the order, the first one marked next', () => {
    const out = forecastWeek(input());
    expect(out[MON]).toEqual({ slot: 'A', kind: 'next' });
    expect(out[shiftIso(MON, 2)]).toEqual({ slot: 'B', kind: 'forecast' });
    expect(out[shiftIso(MON, 4)]).toEqual({ slot: 'C', kind: 'forecast' });
    expect(out[shiftIso(MON, 1)]).toBeUndefined();
  });

  it('shows what was logged, and carries on from it', () => {
    const sessions = [{ date: MON, slot: 'A' as DaySlot }];
    const out = forecastWeek(input({ sessions, today: shiftIso(MON, 1) }));
    expect(out[MON]).toEqual({ slot: 'A', kind: 'done' });
    expect(out[shiftIso(MON, 2)]).toEqual({ slot: 'B', kind: 'next' });
  });

  it('gives the day before golf the first golf-safe workout in the queue', () => {
    // Train Mon, Wed, Fri with golf Saturday: C (bench, raises) goes to Friday
    // even when B is next, and B waits.
    const sessions = [{ date: MON, slot: 'A' as DaySlot }, { date: shiftIso(MON, 2), slot: 'B' as DaySlot }];
    const out = forecastWeek(input({ sessions, today: shiftIso(MON, 3), rotation: { ...plan, trainingDays: [1, 3, 5, 7] } }));
    expect(out[shiftIso(MON, 4)]).toEqual({ slot: 'C', kind: 'next' });
    expect(out[shiftIso(MON, 6)]).toEqual({ slot: 'D', kind: 'forecast' });
  });

  it('knows the golf eve from the usual golf weekday before a round is on the calendar', () => {
    const out = forecastWeek(input({ golf: [], golfWeekdays: [6], today: shiftIso(MON, 3), rotation: { ...plan, trainingDays: [4, 5] } }));
    expect(out[shiftIso(MON, 3)]?.slot).toBe('A');
    expect(out[shiftIso(MON, 4)]?.slot).toBe('C');
  });

  it('keeps a hand-placed date and an emptied one', () => {
    const out = forecastWeek(input({ dates: { [shiftIso(MON, 1)]: 'C', [shiftIso(MON, 2)]: null } }));
    expect(out[MON]?.slot).toBe('A');
    expect(out[shiftIso(MON, 1)]).toEqual({ slot: 'C', kind: 'forecast' });
    expect(out[shiftIso(MON, 2)]).toBeUndefined();
    // C was taken by hand and B carries grip work, so the golf eve takes the
    // next golf-safe one in the queue: D.
    expect(out[shiftIso(MON, 4)]).toEqual({ slot: 'D', kind: 'forecast' });
  });

  it('shows nothing before the plan starts or after it ends', () => {
    const late = { ...plan, start: shiftIso(MON, 2) };
    expect(forecastWeek(input({ rotation: late }))[MON]).toBeUndefined();
    expect(forecastWeek(input({ rotation: late }))[shiftIso(MON, 2)]?.slot).toBe('A');
    const after = Array.from({ length: 7 }, (_, i) => shiftIso(rotationEnd(plan), 1 + i));
    // On track: nothing after the end. A plan behind runs on; see below.
    expect(forecastWeek(input({ weekDates: after }))).toEqual({});
  });

  it('counts weeks from the Monday of the start week', () => {
    expect(rotationWeekOf(plan, MON)).toBe(1);
    expect(rotationWeekOf(plan, shiftIso(MON, 13))).toBe(2);
    expect(rotationWeekOf(plan, shiftIso(MON, -1))).toBe(0);
    expect(rotationEnd(plan)).toBe(shiftIso(MON, 55));
    expect(rotationWeekOf(plan, shiftIso(MON, 56))).toBe(9);
  });
});

describe('the day sheet offer', () => {
  it('puts the next workout first, and the golf-safe one first on a golf eve', () => {
    const base = { rotation: plan, sessions: [], dates: {}, entries, exercisesById: byId, golf, today: MON };
    expect(offerFor(shiftIso(MON, 1), base)).toMatchObject({ first: 'A', golfEve: false });
    expect(offerFor(shiftIso(MON, 4), base)).toMatchObject({ first: 'C', golfEve: true });
  });
});

describe('a missed workout carries over, and says so', () => {
  /* Each workout once a week (2026-12-05): 8 weeks of A-D is 32 workouts,
     whatever the usual days are. Any day can hold one, so nothing is missed
     until a week ends without it; then it runs on past the end. */
  const END = rotationEnd(plan);
  const nextMonday = shiftIso(END, 1);
  const lastWeek = Array.from({ length: 7 }, (_, i) => shiftIso(nextMonday, i));
  const weekOf = (n: number, slots: DaySlot[]) =>
    slots.map((slot, i) => ({ date: shiftIso(MON, 7 * (n - 1) + i * 2), slot }));
  const full = (weeks: number) => Array.from({ length: weeks }, (_, i) => weekOf(i + 1, ['A', 'B', 'C', 'D'])).flat();

  it('holds every workout once a week, whatever the usual days are', () => {
    expect(planBalance(plan, [], {}, MON)).toMatchObject({ target: 32, done: 0, daysLeft: 32, behind: 0 });
    // A usual day lost from Settings changes nothing: this wiped the catch-up weeks.
    expect(planBalance({ ...plan, trainingDays: [6] }, [], {}, MON)).toMatchObject({ target: 32, behind: 0 });
  });

  it('misses nothing while the week still has room', () => {
    // Tuesday, nothing done yet: six days left for four workouts.
    expect(planBalance(plan, [], {}, shiftIso(MON, 1)).behind).toBe(0);
  });

  it('is one behind when a week ends without one of its workouts', () => {
    const sessions = weekOf(1, ['A', 'B', 'C']);
    expect(planBalance(plan, sessions, {}, shiftIso(MON, 7))).toMatchObject({ done: 3, remaining: 29, behind: 1 });
  });

  it('wins it back with an extra workout in a later week', () => {
    const sessions = [...weekOf(1, ['A', 'B', 'C']), ...weekOf(2, ['D', 'A', 'B', 'C']), { date: shiftIso(MON, 13), slot: 'D' as DaySlot }];
    expect(planBalance(plan, sessions, {}, shiftIso(MON, 14)).behind).toBe(0);
  });

  it('counts cleared days only when they leave no room', () => {
    // Friday with two workouts left this week and three days to do them.
    const fri = shiftIso(MON, 4);
    const sessions = weekOf(1, ['A', 'B']);
    expect(planBalance(plan, sessions, {}, fri).behind).toBe(0);
    // Saturday and Sunday cleared: one day left for two workouts.
    expect(planBalance(plan, sessions, { [shiftIso(MON, 5)]: null, [shiftIso(MON, 6)]: null }, fri).behind).toBe(1);
  });

  it('forecasts the behind workouts into week 9, and nothing past them', () => {
    // Week 7 ended two short; week 8 has room for its own four.
    const sessions = [...full(6), ...weekOf(7, ['A', 'B'])];
    const today = shiftIso(MON, 7 * 7);
    expect(planBalance(plan, sessions, {}, today).behind).toBe(2);
    const out = forecastWeek(input({ weekDates: lastWeek, sessions, today, golf: [] }));
    const placed = lastWeek.filter((date) => out[date] !== undefined);
    expect(placed).toEqual([nextMonday, shiftIso(nextMonday, 2)]);
    expect(out[shiftIso(nextMonday, 4)]).toBeUndefined();
  });

  it('pencils catch-ups onto the days they train when the usual days fall short', () => {
    // Usual days lost (Saturday only), but they have been training Mon/Wed/Fri/Sun.
    const lost: Rotation = { ...plan, trainingDays: [6] };
    const sessions = [...full(6), ...weekOf(7, ['A', 'B'])];
    const today = shiftIso(MON, 7 * 7);
    expect(pencilDays(lost, sessions, today)).toEqual([1, 3, 5, 6]);
    const out = forecastWeek(input({ rotation: lost, weekDates: lastWeek, sessions, today, golf: [] }));
    expect(lastWeek.filter((date) => out[date] !== undefined)).toHaveLength(2);
  });

  it('shows nothing after the end when the plan is on track', () => {
    const out = forecastWeek(input({ weekDates: lastWeek, golf: [] }));
    expect(lastWeek.some((date) => out[date] !== undefined)).toBe(false);
  });
});

describe('each workout once a week', () => {
  const five: Rotation = { ...plan, trainingDays: [1, 2, 3, 4, 5] };

  it('leaves a fifth usual day empty rather than going round again', () => {
    const out = forecastWeek(input({ rotation: five, golf: [] }));
    expect(week.map((d) => out[d]?.slot)).toEqual(['A', 'B', 'C', 'D', undefined, undefined, undefined]);
  });

  it('does not forecast a workout the week already logged', () => {
    const sessions = [{ date: MON, slot: 'A' as DaySlot }];
    const out = forecastWeek(input({ rotation: five, sessions, today: shiftIso(MON, 1), golf: [] }));
    expect(week.map((d) => out[d]?.slot)).toEqual(['A', 'B', 'C', 'D', undefined, undefined, undefined]);
  });

  it('marks a second copy placed by hand as a catch-up, after the usual one', () => {
    const fri = shiftIso(MON, 4);
    const out = forecastWeek(input({ dates: { [fri]: 'A' }, golf: [] }));
    expect(out[MON]).toEqual({ slot: 'A', kind: 'next' });
    expect(out[fri]).toEqual({ slot: 'A', kind: 'catchup' });
    expect(catchUpsIn(out, week)).toEqual([fri]);
  });

  it('treats a copy placed before the usual day as the week\'s one copy', () => {
    // A on Monday by hand when Wednesday would have had it: Wednesday moves on.
    const late: Rotation = { ...plan, trainingDays: [3, 5] };
    const out = forecastWeek(input({ rotation: late, dates: { [MON]: 'A' }, golf: [] }));
    expect(out[MON]).toEqual({ slot: 'A', kind: 'next' });
    expect(out[shiftIso(MON, 2)]?.slot).toBe('B');
    expect(catchUpsIn(out, week)).toEqual([]);
  });
});

describe('the catch-up tail has a limit', () => {
  const END = rotationEnd(plan);

  it('runs no more than the catch-up weeks past the end, and counts what is dropped', () => {
    // Four weeks with nothing done: 16 behind, and two weeks over hold 8.
    const today = shiftIso(MON, 7 * 4);
    const balance = planBalance(plan, [], {}, today);
    expect(balance.behind).toBe(16);
    expect(balance.dropped).toBe(16 - CATCH_UP_WEEKS * 4);
    const beyond = Array.from({ length: 7 }, (_, i) => shiftIso(END, CATCH_UP_WEEKS * 7 + 1 + i));
    expect(forecastWeek(input({ weekDates: beyond, today, golf: [] }))).toEqual({});
  });
});
