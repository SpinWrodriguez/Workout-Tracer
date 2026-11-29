// @vitest-environment jsdom
/*
 * Edges the first Food suite (food.test.ts) leaves open: ordering and limits in
 * the past-meal search, the exact cut-over day for automatic activity, the
 * cloud check's failure paths and its 24-hour boundary, and the load clean-up.
 */
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { pastMealIndex, searchPastMeals } from './pastMeals.js';
import { AUTO_ACTIVITY_FROM, activityByDate, activityFor, workoutEntries } from './autoActivity.js';
import { PHOTO_SYNC_EVERY_MS, PHOTO_SYNC_KEY, encodeKey, listAllPhotos, missingKeys, storageSync } from './storage.js';
import { photoClear, photoGetPrefix, photoKeys, photoSet } from './db.js';
import { normalizeData } from './data.js';
import { SLOTS } from './constants.js';

type Entry = { item: { n: string; k: number }; date: string; slot: string; idx: number; count: number };
const item = (n: string, k: number) => ({ custom: true, n, k, p: 10, c: 10, f: 5 });

describe('past-meal search: order, limits and odd entries', () => {
  const selections = {
    '2026-11-01': { lunch: [item('Chicken wrap', 450)], dinner: [item('Chicken curry', 700)] },
    '2026-11-10': { lunch: [item('Chicken wrap', 470)] },
    '2026-11-15': { breakfast: ['b_eggs', 's_skip', item('  ', 10)], lunch: [item('Chicken salad', 380)] },
    '2026-11-20': { dinner: [item('Chicken curry', 720)] },
  };
  const index: Entry[] = pastMealIndex(selections, null);

  it('lists the most recent first, and the more-eaten first on the same day', () => {
    expect(searchPastMeals(index, 'chicken').map((e: Entry) => e.item.n)).toEqual(['Chicken curry', 'Chicken salad', 'Chicken wrap']);
    const sameDay: Entry[] = pastMealIndex({
      '2026-11-01': { lunch: [item('Toast', 100)] },
      '2026-11-02': { lunch: [item('Apple', 80), item('Toast', 100)] },
    }, null);
    expect(sameDay.map((e) => e.item.n)).toEqual(['Toast', 'Apple']);
  });

  it('stops at the limit', () => {
    expect(searchPastMeals(index, 'chicken', { limit: 2 })).toHaveLength(2);
    expect(searchPastMeals(index, '', { limit: 1 })).toHaveLength(1);
  });

  it('an empty query lists everything, up to the limit', () => {
    expect(searchPastMeals(index, '   ').length).toBe(index.length);
  });

  it('resolves catalogue keys, and skips "skip" entries and blank names', () => {
    const names = index.map((e) => e.item.n);
    expect(names.some((n) => /egg/i.test(n))).toBe(true);
    expect(names.some((n) => n.trim() === '')).toBe(false);
    expect(names).not.toContain('Skip');
  });

  it('copes with no log at all', () => {
    expect(pastMealIndex(undefined, '2026-11-29')).toEqual([]);
    expect(pastMealIndex({}, '2026-11-29')).toEqual([]);
    expect(searchPastMeals([], 'anything')).toEqual([]);
  });

  it('is not fooled by a different-case or padded saved-meal name', () => {
    expect(searchPastMeals(index, 'wrap', { exclude: new Set(['chicken wrap']) } as never)).toEqual([]);
  });
});

describe('automatic activity: the cut-over day itself', () => {
  const workouts = [
    { date: '2026-11-28', n: 'Upper', k: 300 },
    { date: AUTO_ACTIVITY_FROM, n: 'Lower', k: 380 },
  ];
  const golf = [{ date: '2026-11-28', status: 'played' }, { date: AUTO_ACTIVITY_FROM, status: 'played' }];

  it('adds workout and golf on the cut-over day, and nothing the day before', () => {
    expect(activityFor(AUTO_ACTIVITY_FROM, [], workouts, golf, AUTO_ACTIVITY_FROM).map((e: { auto: string }) => e.auto)).toEqual(['workout', 'golf']);
    expect(activityFor('2026-11-28', [], workouts, golf, AUTO_ACTIVITY_FROM)).toEqual([]);
  });

  it('workoutEntries keeps the cut-over day and drops the day before', () => {
    const acts = [
      { date: '2026-11-28', name: 'Workout A (est.)', kcal: 300, source: 'workout' },
      { date: AUTO_ACTIVITY_FROM, name: 'Workout (est.)', kcal: '250.4', source: 'workout' },
    ];
    // net of resting burn: 250.4 × (3.5 − 1) / 3.5 = 178.9
    expect(workoutEntries(acts, [])).toEqual([{ date: AUTO_ACTIVITY_FROM, n: 'Workout', k: 179 }]);
  });

  it('activityByDate leaves out pre-cut-over workouts and future golf', () => {
    const map = activityByDate({}, workouts, [...golf, { date: '2026-12-01', status: 'planned' }], AUTO_ACTIVITY_FROM);
    expect(Object.keys(map)).toEqual([AUTO_ACTIVITY_FROM]);
  });

  it('a typed non-gym entry does not hide the workout', () => {
    const list = activityFor(AUTO_ACTIVITY_FROM, [{ n: 'Driving range', k: 150 }], workouts, [], AUTO_ACTIVITY_FROM);
    expect(list.map((e: { n: string }) => e.n)).toEqual(['Driving range', 'Lower']);
  });

  it('does not mutate the typed entries it is given', () => {
    const typed = [{ n: 'Walk', k: 100 }];
    activityFor(AUTO_ACTIVITY_FROM, typed, workouts, golf, AUTO_ACTIVITY_FROM);
    expect(typed).toEqual([{ n: 'Walk', k: 100 }]);
  });
});

function fakeClient(names: string[], opts: { listError?: unknown; downloadNull?: Set<string> } = {}) {
  const downloads: string[] = [];
  return {
    downloads,
    storage: {
      from: () => ({
        list: async (_f: string, { limit, offset }: { limit: number; offset: number }) =>
          opts.listError
            ? { data: null, error: opts.listError }
            : { data: names.slice(offset, offset + limit).map((name) => ({ name })), error: null },
        download: async (path: string) => {
          downloads.push(path);
          if (opts.downloadNull?.has(path)) return { data: null, error: { message: 'Object not found' } };
          return { data: new Blob(['x'], { type: 'image/jpeg' }), error: null };
        },
      }),
    },
  };
}

describe('the cloud check: failures and the 24-hour boundary', () => {
  beforeEach(async () => {
    await photoClear();
    localStorage.clear();
  });

  it('a failed listing reports nothing and leaves the stamp alone, so the next launch tries again', async () => {
    const client = fakeClient([], { listError: new Error('offline') });
    expect(await storageSync('u', { client, now: 1_000 })).toEqual([]);
    expect(localStorage.getItem(PHOTO_SYNC_KEY)).toBeNull();
  });

  it('listAllPhotos surfaces a Supabase error rather than returning a partial list', async () => {
    await expect(listAllPhotos(fakeClient([], { listError: new Error('denied') }), 'u')).rejects.toThrow('denied');
  });

  it('a download answered with an error (not thrown) is skipped, not stored', async () => {
    const bad = `u/${encodeKey('meal:1')}`;
    const client = fakeClient([encodeKey('meal:1'), encodeKey('meal:2')], { downloadNull: new Set([bad]) });
    expect(await storageSync('u', { client, force: true })).toEqual(['meal:2']);
    expect(await photoKeys()).toEqual(['meal:2']);
  });

  it('downloads in batches past six and keeps every photo', async () => {
    const keys = Array.from({ length: 14 }, (_, i) => `meal:${String(i).padStart(2, '0')}`);
    const client = fakeClient(keys.map(encodeKey));
    const added = await storageSync('u', { client, force: true });
    expect([...added].sort()).toEqual(keys);
    expect(await photoKeys()).toHaveLength(14);
  });

  it('runs again at exactly 24 hours, not a millisecond before', async () => {
    const t0 = 1_700_000_000_000;
    localStorage.setItem(PHOTO_SYNC_KEY, String(t0));
    const early = fakeClient([encodeKey('meal:a')]);
    expect(await storageSync('u', { client: early, now: t0 + PHOTO_SYNC_EVERY_MS - 1 })).toEqual([]);
    expect(early.downloads).toEqual([]);
    const due = fakeClient([encodeKey('meal:a')]);
    expect(await storageSync('u', { client: due, now: t0 + PHOTO_SYNC_EVERY_MS })).toEqual(['meal:a']);
  });

  it('a forced run ignores a fresh stamp and then updates it', async () => {
    localStorage.setItem(PHOTO_SYNC_KEY, '5');
    expect(await storageSync('u', { client: fakeClient([encodeKey('meal:a')]), force: true, now: 10 })).toEqual(['meal:a']);
    expect(localStorage.getItem(PHOTO_SYNC_KEY)).toBe('10');
  });

  it('a garbage stamp counts as never synced', async () => {
    localStorage.setItem(PHOTO_SYNC_KEY, 'not-a-number');
    // Number('not-a-number') is NaN, and now - NaN < 24h is false, so it runs
    expect(await storageSync('u', { client: fakeClient([encodeKey('meal:a')]), now: 10 })).toEqual(['meal:a']);
  });

  it('missingKeys handles empty input and leaves out everything already held', () => {
    expect(missingKeys([], ['meal:1'])).toEqual([]);
    expect(missingKeys([encodeKey('meal:1')], ['meal:1'])).toEqual([]);
    expect(missingKeys([encodeKey('slot')], [])).toEqual([]);
  });
});

describe('photos by prefix: neighbours that share leading characters', () => {
  beforeEach(() => photoClear());

  it('the trailing colon is what separates 2026-11-2 from 2026-11-29', async () => {
    await photoSet('slot:2026-11-2:lunch', 'A');
    await photoSet('slot:2026-11-29:lunch', 'B');
    expect(Object.keys(await photoGetPrefix('slot:2026-11-2:'))).toEqual(['slot:2026-11-2:lunch']);
    // without it the neighbour leaks in, which is why every caller ends the prefix with ':'
    expect(Object.keys(await photoGetPrefix('slot:2026-11-2')).sort()).toEqual(['slot:2026-11-2:lunch', 'slot:2026-11-29:lunch'].sort());
  });

  it('"meal:" never matches a slot, and an empty store gives an empty map', async () => {
    expect(await photoGetPrefix('meal:')).toEqual({});
    await photoSet('slot:2026-11-29:meal', 'S');
    await photoSet('mealx:1', 'X');
    expect(await photoGetPrefix('meal:')).toEqual({});
  });
});

describe('food data clean-up: the rest of normalizeData', () => {
  it('returns a fresh document for nothing', () => {
    const d = normalizeData(null);
    expect(d.selections).toEqual({});
    expect(d.goals.kcal).toBe(1800);
  });

  it('gives every day every slot as an array, wrapping a single item', () => {
    const d = normalizeData({ selections: { '2026-11-29': { lunch: 'l_lean', dinner: [item('X', 1)] } } });
    const day = (d.selections as Record<string, Record<string, unknown[]>>)['2026-11-29']!;
    expect(Object.keys(day).sort()).toEqual(SLOTS.map((s: { key: string }) => s.key).sort());
    expect(day.lunch).toEqual(['l_lean']);
    expect(day.breakfast).toEqual([]);
  });

  it('keeps a day\'s checked flags, and gives a day without any an empty map', () => {
    const d = normalizeData({ selections: { a: {}, b: {} }, checked: { a: { lunch: true } } });
    expect(d.checked).toEqual({ a: { lunch: true }, b: {} });
  });

  it('drops checked flags for days with no selections', () => {
    expect(normalizeData({ checked: { orphan: { lunch: true } } }).checked).toEqual({});
  });

  it('strips photos from saved meals, fills missing goals, and replaces a malformed waist log', () => {
    const d = normalizeData({ savedMeals: [{ id: '1', n: 'A', photo: 'data:...' }], goals: { kcal: 2000 }, waist: { bad: true } });
    expect(d.savedMeals).toEqual([{ id: '1', n: 'A' }]);
    expect(d.goals).toMatchObject({ kcal: 2000, protein: 150, maintenance: 2200 });
    expect(d.waist).toEqual([]);
  });
});
