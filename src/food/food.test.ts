// @vitest-environment jsdom
/*
 * The Food half (the Nutrition app, merged in 2026-11-29). The Nutrition app had
 * no tests; these cover the logic the merge added or rewrote, plus the data
 * clean-up every load depends on.
 */
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { pastMealIndex, searchPastMeals } from './pastMeals.js';
import { AUTO_ACTIVITY_FROM, GOLF_KCAL, activityByDate, activityFor, workoutEntries } from './autoActivity.js';
import { PHOTO_SYNC_KEY, decodeKey, encodeKey, listAllPhotos, missingKeys, storageFetch, storageSync } from './storage.js';
import { photoClear, photoGet, photoGetPrefix, photoKeys, photoSet } from './db.js';
import { normalizeData } from './data.js';
import { one, sumSlot } from './constants.js';

const item = (n: string, k: number, extra: Record<string, unknown> = {}) => ({ custom: true, n, k, p: 10, c: 10, f: 5, ...extra });

describe('past-meal search', () => {
  const selections = {
    '2026-11-20': { lunch: [item('Double Chicken Sub', 380)], dinner: [item('Arepa with eggs', 500), item('Coke', 140)] },
    '2026-11-27': { lunch: [item('double chicken sub ', 400)] },
    '2026-11-29': { breakfast: [item('Scrambled Eggs on Toast', 392)] },
  };

  it('keeps one row per name, with the latest macros and how often it was eaten', () => {
    const index = pastMealIndex(selections, '2026-11-29');
    const sub = index.find((e: { item: { n: string } }) => e.item.n.trim().toLowerCase() === 'double chicken sub');
    expect(sub.count).toBe(2);
    expect(sub.item.k).toBe(400);
    expect(sub.date).toBe('2026-11-27');
  });

  it('leaves out the day being edited', () => {
    const index = pastMealIndex(selections, '2026-11-29');
    expect(index.some((e: { item: { n: string } }) => e.item.n.startsWith('Scrambled'))).toBe(false);
  });

  it('matches every word in any order, most recent first, and skips saved meals', () => {
    const index = pastMealIndex(selections, '2026-11-29');
    expect(searchPastMeals(index, 'sub chicken').map((e: { date: string }) => e.date)).toEqual(['2026-11-27']);
    expect(searchPastMeals(index, 'arepa eggs')).toHaveLength(1);
    expect(searchPastMeals(index, 'chicken', { exclude: new Set(['double chicken sub']) } as never)).toHaveLength(0);
  });

  it('records the slot position, so only a meal\'s first item brings its photo', () => {
    const index = pastMealIndex(selections, '2026-11-29');
    expect(index.find((e: { item: { n: string } }) => e.item.n === 'Arepa with eggs').idx).toBe(0);
    expect(index.find((e: { item: { n: string } }) => e.item.n === 'Coke').idx).toBe(1);
  });
});

describe('activity that logs itself', () => {
  const today = '2026-12-02';
  const workouts = [
    { date: '2026-11-30', n: 'Lower Body Heavy', k: 380 },
    { date: '2026-12-01', n: 'Upper Push Heavy', k: 350 },
  ];
  const golf = [{ date: '2026-12-02', status: 'planned' }, { date: '2026-12-05', status: 'planned' }];

  it('adds a saved workout to its day', () => {
    expect(activityFor('2026-11-30', [], workouts, golf, today)).toEqual([{ n: 'Lower Body Heavy', k: 380, auto: 'workout' }]);
  });

  it('never touches days before the cut-over, which already carry typed entries', () => {
    const typed = [{ n: 'Gym session', k: 200 }];
    expect(activityFor('2026-11-26', typed, [{ date: '2026-11-26', n: 'Lower', k: 400 }], [{ date: '2026-11-26', status: 'played' }], today)).toEqual(typed);
    expect(AUTO_ACTIVITY_FROM).toBe('2026-11-29');
  });

  it('lets a typed gym entry stand instead of the automatic one, so nothing counts twice', () => {
    const typed = [{ n: 'Gym session', k: 200 }];
    expect(activityFor('2026-11-30', typed, workouts, golf, today)).toEqual(typed);
  });

  it('counts a planned round once its day is over, a played one from that day, never a future one', () => {
    // planned for today: not yet (it may not happen)
    expect(activityFor('2026-12-02', [], workouts, golf, today)).toEqual([]);
    // planned for yesterday: counts now the day is over
    expect(activityFor('2026-12-02', [], workouts, golf, '2026-12-03')).toEqual([{ n: 'Golf · 18 holes', k: GOLF_KCAL, auto: 'golf' }]);
    // marked played today: counts today
    expect(activityFor('2026-12-02', [], workouts, [{ date: '2026-12-02', status: 'played' }], today)).toEqual([{ n: 'Golf · 18 holes', k: GOLF_KCAL, auto: 'golf' }]);
    expect(activityFor('2026-12-05', [], workouts, golf, today)).toEqual([]);
  });

  it('counts nine holes as half a round, and lets a typed golf entry stand instead', () => {
    const nine = [{ date: '2026-12-01', status: 'played', holes: 9 }];
    expect(activityFor('2026-12-01', [], [], nine, today)).toEqual([{ n: 'Golf · 9 holes', k: Math.round(GOLF_KCAL / 2), auto: 'golf' }]);
    expect(activityFor('2026-12-01', [{ n: 'Golf 9 holes', k: 500 }], [], nine, today)).toEqual([{ n: 'Golf 9 holes', k: 500 }]);
  });

  it('does not let a typed "Golf session" hide the day\'s workout', () => {
    const list = activityFor('2026-11-30', [{ n: 'Golf session', k: 300 }], workouts, golf, today);
    expect(list.map((e: { n: string }) => e.n)).toEqual(['Golf session', 'Lower Body Heavy']);
  });

  it('keeps typed entries first, so the Remove button\'s index is the typed array\'s', () => {
    const list = activityFor('2026-12-01', [{ n: 'Walk 30 min', k: 150 }], workouts, golf, today);
    expect(list.map((e: { n: string }) => e.n)).toEqual(['Walk 30 min', 'Upper Push Heavy']);
  });

  it('builds a by-date map over typed, workout and golf days', () => {
    const map = activityByDate({ '2026-11-20': [{ n: 'Gardening', k: 250 }] }, workouts, golf, '2026-12-03');
    expect(Object.keys(map).sort()).toEqual(['2026-11-20', '2026-11-30', '2026-12-01', '2026-12-02']);
  });

  it('names an automatic workout after the session, not its slot letter', () => {
    const acts = [{ date: '2026-11-30', name: 'Workout E (est.)', kcal: 381.6, source: 'workout' }, { date: '2026-11-30', name: 'Golf', kcal: 900, source: 'manual' }];
    const sessions = [{ date: '2026-11-30', daySlot: 'E', daySlotName: 'Lower Body Heavy' }];
    // the Workout app's gross estimate, net of resting burn: 381.6 × 2.5 / 3.5 = 272.6
    expect(workoutEntries(acts, sessions)).toEqual([{ date: '2026-11-30', n: 'Lower Body Heavy', k: 273 }]);
    expect(workoutEntries([{ date: '2026-11-20', name: 'Workout A (est.)', kcal: 300, source: 'workout' }], [])).toEqual([]);
  });
});

/* A stand-in for supabase.storage: pages of `list`, and `download` by path. */
function fakeClient(names: string[], { failDownload = new Set<string>() } = {}) {
  const calls: Array<{ limit: number; offset: number }> = [];
  const downloads: string[] = [];
  return {
    calls,
    downloads,
    storage: {
      from: () => ({
        list: async (_folder: string, { limit, offset }: { limit: number; offset: number }) => {
          calls.push({ limit, offset });
          return { data: names.slice(offset, offset + limit).map((name) => ({ name })), error: null };
        },
        download: async (path: string) => {
          downloads.push(path);
          if (failDownload.has(path)) throw new Error('network');
          return { data: new Blob(['jpeg-bytes'], { type: 'image/jpeg' }), error: null };
        },
      }),
    },
  };
}

describe('photos: the cloud check', () => {
  beforeEach(async () => {
    await photoClear();
    localStorage.clear();
  });

  it('round-trips a key through the cloud file name', () => {
    expect(decodeKey(encodeKey('slot:2026-11-29:lunch'))).toBe('slot:2026-11-29:lunch');
  });

  it('pages through the folder: no 1,000-photo ceiling', async () => {
    const names = Array.from({ length: 2500 }, (_, i) => encodeKey(`slot:2026-01-01:s${i}`));
    const client = fakeClient(names);
    const all = await listAllPhotos(client, 'user-1', 1000);
    expect(all).toHaveLength(2500);
    expect(client.calls.map((c) => c.offset)).toEqual([0, 1000, 2000]);
  });

  it('stops on an exactly full last page', async () => {
    const client = fakeClient(Array.from({ length: 2000 }, (_, i) => encodeKey(`meal:${i}`)));
    expect(await listAllPhotos(client, 'u', 1000)).toHaveLength(2000);
    expect(client.calls).toHaveLength(3);
  });

  it('finds only the keys the phone lacks, ignoring names it cannot read', () => {
    const names = [encodeKey('slot:2026-11-29:lunch'), encodeKey('meal:abc'), '!!not-base64!!', encodeKey('other:thing')];
    expect(missingKeys(names, ['meal:abc']).map((m: { key: string }) => m.key)).toEqual(['slot:2026-11-29:lunch']);
  });

  it('downloads what is missing and reports the keys it added', async () => {
    await photoSet('meal:abc', 'data:image/jpeg;base64,AAAA');
    const client = fakeClient([encodeKey('meal:abc'), encodeKey('slot:2026-11-29:lunch')]);
    const added = await storageSync('user-1', { client, force: true });
    expect(added).toEqual(['slot:2026-11-29:lunch']);
    expect(client.downloads).toEqual([`user-1/${encodeKey('slot:2026-11-29:lunch')}`]);
    expect(String(await photoGet('slot:2026-11-29:lunch'))).toMatch(/^data:image\/jpeg;base64,/);
  });

  it('runs at most once a day unless forced', async () => {
    const client = fakeClient([encodeKey('slot:2026-11-29:lunch')]);
    const now = Date.UTC(2026, 10, 29, 9);
    await storageSync('u', { client, now });
    expect(client.calls).toHaveLength(1);
    expect(localStorage.getItem(PHOTO_SYNC_KEY)).toBe(String(now));
    await storageSync('u', { client, now: now + 60 * 60 * 1000 });
    expect(client.calls).toHaveLength(1);
    await storageSync('u', { client, now: now + 25 * 60 * 60 * 1000 });
    expect(client.calls).toHaveLength(2);
  });

  it('keeps going past one failed download', async () => {
    const bad = `u/${encodeKey('slot:2026-11-28:dinner')}`;
    const client = fakeClient([encodeKey('slot:2026-11-28:dinner'), encodeKey('slot:2026-11-29:lunch')], { failDownload: new Set([bad]) });
    expect(await storageSync('u', { client, force: true })).toEqual(['slot:2026-11-29:lunch']);
  });

  it('does not mark the day checked when a download failed, so it retries next launch', async () => {
    const client = fakeClient([encodeKey('slot:2026-11-29:lunch')], { failDownload: new Set([`u/${encodeKey('slot:2026-11-29:lunch')}`]) });
    await storageSync('u', { client, force: true });
    expect(localStorage.getItem(PHOTO_SYNC_KEY)).toBeNull();
  });

  it('fetches one photo by key, and returns null when the cloud has none', async () => {
    const client = fakeClient([encodeKey('meal:1')]);
    expect(String(await storageFetch('u', 'meal:1', client))).toMatch(/^data:image\/jpeg;base64,/);
    const empty = { storage: { from: () => ({ download: async () => ({ data: null, error: { message: 'Object not found' } }) }) } };
    expect(await storageFetch('u', 'meal:2', empty)).toBeNull();
    expect(await storageFetch(undefined as never, 'meal:1', client)).toBeNull();
  });

  it('does nothing without a signed-in user', async () => {
    const client = fakeClient([encodeKey('meal:x')]);
    expect(await storageSync(undefined, { client, force: true })).toEqual([]);
    expect(client.calls).toHaveLength(0);
  });
});

describe('photos: reading only what a screen shows', () => {
  beforeEach(() => photoClear());

  it('reads one day\'s meals by prefix, and nothing from neighbouring days', async () => {
    await photoSet('slot:2026-11-29:lunch', 'L');
    await photoSet('slot:2026-11-29:dinner', 'D');
    await photoSet('slot:2026-11-2:lunch', 'other');
    await photoSet('slot:2026-11-30:lunch', 'next');
    await photoSet('meal:1', 'M');
    expect(await photoGetPrefix('slot:2026-11-29:')).toEqual({ 'slot:2026-11-29:dinner': 'D', 'slot:2026-11-29:lunch': 'L' });
    expect(Object.keys(await photoGetPrefix('meal:'))).toEqual(['meal:1']);
    expect(await photoKeys()).toHaveLength(5);
  });
});

describe('food data clean-up on load', () => {
  it('seeds the creatine marker once, and keeps an emptied list empty', () => {
    expect(normalizeData({}).markers).toEqual([{ date: '2026-08-31', label: 'Creatine start' }]);
    expect(normalizeData({ markers: [] }).markers).toEqual([]);
  });

  it('totals a meal, skipping catalogue "skip" entries', () => {
    // 's_skip' is a catalogue "skip" entry: the title promises it is left out, so include one
    expect(sumSlot([item('A', 100), 's_skip', item('B', 50)])).toEqual({ k: 150, p: 20, c: 20, f: 10 });
    expect(sumSlot(['s_skip'])).toEqual({ k: 0, p: 0, c: 0, f: 0 });
    expect(one(item('A', 1)).n).toBe('A');
  });
});
