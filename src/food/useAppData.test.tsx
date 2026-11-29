// @vitest-environment jsdom
/*
 * useAppData at the hook level: the two behaviours the merge changed that the
 * pure-function suite (food.test.ts) cannot reach.
 *
 *   1. Logging a meal means it was eaten. addItem / replaceItem / setSlotItems
 *      set `checked`, emptying a slot via removeItem clears it, and only the AI
 *      plan writes food without checking it. Every eaten-based figure reads
 *      `checked`, so a slip here silently drops meals from the averages.
 *   2. Photos load on demand: only the visible week (and days a search asks
 *      for) are read from IndexedDB, and setSlotPhotoIfEmpty checks IndexedDB,
 *      not just memory, before writing.
 *
 * Supabase is a stand-in (the module the hook and storage.js both import), the
 * photo store is fake-indexeddb, and useLiveQuery returns its default so the
 * Workout database is never queried.
 */
import 'fake-indexeddb/auto';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const cloud = vi.hoisted(() => ({
  files: [] as string[],
  downloads: [] as string[],
  uploads: [] as string[],
  // the nutrition_data row, when a test needs one
  row: null as Record<string, unknown> | null,
}));

vi.mock('./supabase.js', () => {
  const table = {
    select: () => ({
      eq: () => ({
        single: async () =>
          cloud.row ? { data: { data: structuredClone(cloud.row) }, error: null } : { data: null, error: { code: 'PGRST116' } },
      }),
    }),
    upsert: async () => ({ error: null }),
  };
  return {
    supabase: {
      from: () => table,
      storage: {
        from: () => ({
          list: async (_folder: string, { limit, offset }: { limit: number; offset: number }) => ({
            data: cloud.files.slice(offset, offset + limit).map((name) => ({ name })),
            error: null,
          }),
          download: async (path: string) => {
            cloud.downloads.push(path);
            // like Storage: a file that isn't there comes back as an error, not a blob
            if (!cloud.files.includes(path.split('/')[1] ?? '')) return { data: null, error: { message: 'Object not found' } };
            return { data: new Blob(['jpeg'], { type: 'image/jpeg' }), error: null };
          },
          upload: async (path: string) => {
            cloud.uploads.push(path);
            return { error: null };
          },
          remove: async () => ({ error: null }),
        }),
      },
    },
  };
});

vi.mock('./db.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./db.js')>();
  return { ...real, photoGetPrefix: vi.fn(real.photoGetPrefix) };
});

vi.mock('dexie-react-hooks', () => ({
  useLiveQuery: (_query: unknown, _deps: unknown, fallback: unknown) => fallback,
}));

import { useAppData } from './hooks/useAppData.js';
import { photoClear, photoGet, photoGetPrefix, photoSet } from './db.js';
import { encodeKey, PHOTO_SYNC_KEY } from './storage.js';
import { STORE, localDateISO, shiftISO } from './constants.js';

const prefixSpy = vi.mocked(photoGetPrefix);
const today = localDateISO();
const item = (n: string, k: number) => ({ custom: true, n, k, p: 10, c: 10, f: 5 });
type Dict = Record<string, Record<string, unknown> | undefined>;

/** Start the hook from a stored document, the way the app does on launch. */
function seed(doc: Record<string, unknown>) {
  localStorage.setItem(STORE, JSON.stringify(doc));
}

/** Let the mount effects (meal photos, the visible week) settle. */
async function mount(userId: string | null = null) {
  const hook = renderHook(({ uid }) => useAppData(uid as never), { initialProps: { uid: userId } });
  await waitFor(() => expect(prefixSpy).toHaveBeenCalledWith(`slot:${today}:`));
  await act(async () => {});
  return hook;
}

beforeEach(async () => {
  localStorage.clear();
  await photoClear();
  cloud.files = [];
  cloud.downloads = [];
  prefixSpy.mockClear();
});

afterEach(() => cleanup());

describe('logging a meal marks it eaten', () => {
  it('addItem checks the slot and counts it in what was eaten', async () => {
    const { result } = await mount();
    act(() => result.current.addItem('lunch', item('Chicken sub', 400)));
    expect(result.current.chk.lunch).toBe(true);
    expect(result.current.eaten.k).toBe(400);
  });

  it('replaceItem on a planned (unchecked) slot marks it eaten', async () => {
    seed({ selections: { [today]: { dinner: [item('Planned salmon', 550)] } }, checked: {} });
    const { result } = await mount();
    expect(result.current.chk.dinner).toBeFalsy();
    expect(result.current.eaten.k).toBe(0);
    act(() => result.current.replaceItem('dinner', 0, item('Salmon, smaller', 450)));
    expect(result.current.chk.dinner).toBe(true);
    expect(result.current.eaten.k).toBe(450);
  });

  it('removing one of two items leaves the meal eaten; removing the last clears it', async () => {
    const { result } = await mount();
    act(() => {
      result.current.addItem('lunch', item('Sub', 400));
      result.current.addItem('lunch', item('Coke', 140));
    });
    act(() => result.current.removeItem('lunch', 1));
    expect(result.current.chk.lunch).toBe(true);
    expect(result.current.eaten.k).toBe(400);
    act(() => result.current.removeItem('lunch', 0));
    expect(result.current.chk.lunch).toBe(false);
    expect(result.current.sel.lunch).toEqual([]);
  });

  it('removing an item from a planned meal does not mark the rest eaten', async () => {
    seed({ selections: { [today]: { dinner: [item('A', 300), item('B', 200)] } }, checked: {} });
    const { result } = await mount();
    act(() => result.current.removeItem('dinner', 0));
    expect(result.current.chk.dinner).toBeFalsy();
    expect(result.current.eaten.k).toBe(0);
  });

  it('setSlotItems checks a filled slot and unchecks an emptied one', async () => {
    const { result } = await mount();
    act(() => result.current.setSlotItems('breakfast', [item('Eggs', 300), item('Toast', 150)]));
    expect(result.current.chk.breakfast).toBe(true);
    expect(result.current.eaten.k).toBe(450);
    act(() => result.current.setSlotItems('breakfast', []));
    expect(result.current.chk.breakfast).toBe(false);
  });

  it('only marks the slot it touched, and leaves other days alone', async () => {
    const yesterday = shiftISO(today, -1);
    seed({
      selections: { [today]: { dinner: [item('Planned', 500)] }, [yesterday]: { lunch: [item('Old', 300)] } },
      checked: { [yesterday]: { lunch: true } },
    });
    const { result } = await mount();
    act(() => result.current.addItem('lunch', item('Sub', 400)));
    expect(result.current.chk.dinner).toBeFalsy();
    expect((result.current.data.checked as Dict)[yesterday]).toEqual({ lunch: true });
  });

  it('the AI day plan fills empty slots without marking them eaten, and Mark eaten checks them', async () => {
    seed({ savedMeals: [{ id: '1', n: 'Poke bowl', k: 600, p: 40, c: 70, f: 15 }] });
    const { result } = await mount();
    act(() => result.current.applyDayPlan(today, { lunch: 'Poke bowl' }));
    expect(result.current.sel.lunch).toHaveLength(1);
    expect(result.current.chk.lunch).toBeFalsy();
    expect(result.current.eaten.k).toBe(0);
    act(() => result.current.toggleCheck('lunch'));
    expect(result.current.eaten.k).toBe(600);
  });

  it('persists the checked flag with the item, so a relaunch still counts it', async () => {
    const { result, unmount } = await mount();
    act(() => result.current.addItem('lunch', item('Sub', 400)));
    unmount();
    const stored = JSON.parse(localStorage.getItem(STORE) || '{}');
    expect(stored.checked[today].lunch).toBe(true);
  });
});

describe('photos on demand', () => {
  it('reads the visible week on launch, and not days outside it', async () => {
    const old = shiftISO(today, -30);
    await photoSet(`slot:${today}:lunch`, 'TODAY');
    await photoSet(`slot:${old}:lunch`, 'OLD');
    const { result } = await mount();
    await waitFor(() => expect(result.current.photos.lunch).toBe('TODAY'));
    expect(result.current.weekDates).toContain(today);
    expect(Object.keys(result.current.slotPhotos).sort()).toEqual([...result.current.weekDates].sort());
    expect((result.current.slotPhotos as Dict)[old]).toBeUndefined();
    expect(prefixSpy).not.toHaveBeenCalledWith(`slot:${old}:`);
  });

  it('ensurePhotos loads a requested day once, and skips days already loaded', async () => {
    const old = shiftISO(today, -30);
    await photoSet(`slot:${old}:dinner`, 'OLD');
    const { result } = await mount();
    await act(() => result.current.ensurePhotos([old, old, today]));
    expect((result.current.slotPhotos as Dict)[old]).toEqual({ dinner: 'OLD' });
    const reads = prefixSpy.mock.calls.filter(([p]) => p === `slot:${old}:`).length;
    expect(reads).toBe(1);
    expect(prefixSpy.mock.calls.filter(([p]) => p === `slot:${today}:`)).toHaveLength(1);
    await act(() => result.current.ensurePhotos([old]));
    expect(prefixSpy.mock.calls.filter(([p]) => p === `slot:${old}:`)).toHaveLength(1);
  });

  it('a failed read is forgotten, so the day is tried again', async () => {
    const old = shiftISO(today, -30);
    await photoSet(`slot:${old}:dinner`, 'OLD');
    const { result } = await mount();
    prefixSpy.mockRejectedValueOnce(new Error('idb'));
    await act(() => result.current.ensurePhotos([old]));
    expect((result.current.slotPhotos as Dict)[old]).toBeUndefined();
    await act(() => result.current.ensurePhotos([old]));
    expect((result.current.slotPhotos as Dict)[old]).toEqual({ dinner: 'OLD' });
  });

  it('a forced reload replaces the day with what is stored', async () => {
    const old = shiftISO(today, -30);
    await photoSet(`slot:${old}:dinner`, 'V1');
    const { result } = await mount();
    await act(() => result.current.ensurePhotos([old]));
    await photoSet(`slot:${old}:dinner`, 'V2');
    await act(() => result.current.ensurePhotos([old]));
    expect((result.current.slotPhotos as Dict)[old]).toEqual({ dinner: 'V1' });
    await act(() => result.current.ensurePhotos([old], true));
    expect((result.current.slotPhotos as Dict)[old]).toEqual({ dinner: 'V2' });
  });

  it('setSlotPhotoIfEmpty writes to memory and IndexedDB when the slot has no photo', async () => {
    const { result } = await mount();
    await act(() => result.current.setSlotPhotoIfEmpty('lunch', 'CHICKEN'));
    expect(result.current.photos.lunch).toBe('CHICKEN');
    await waitFor(async () => expect(await photoGet(`slot:${today}:lunch`)).toBe('CHICKEN'));
  });

  it('setSlotPhotoIfEmpty never replaces the photo already in memory (the Coke after the chicken)', async () => {
    const { result } = await mount();
    await act(() => result.current.setSlotPhotoIfEmpty('lunch', 'CHICKEN'));
    await act(() => result.current.setSlotPhotoIfEmpty('lunch', 'COKE'));
    expect(result.current.photos.lunch).toBe('CHICKEN');
    expect(await photoGet(`slot:${today}:lunch`)).toBe('CHICKEN');
  });

  it('setSlotPhotoIfEmpty checks IndexedDB too: a stored photo not yet in memory wins, and is shown', async () => {
    const { result } = await mount();
    expect(result.current.photos.lunch).toBeUndefined();
    // arrives after the week was read (another device, via the cloud check)
    await photoSet(`slot:${today}:lunch`, 'STORED');
    await act(() => result.current.setSlotPhotoIfEmpty('lunch', 'NEW'));
    expect(await photoGet(`slot:${today}:lunch`)).toBe('STORED');
    await waitFor(() => expect(result.current.photos.lunch).toBe('STORED'));
  });

  it('setSlotPhoto (re-analysis of the first item) does overwrite', async () => {
    await photoSet(`slot:${today}:lunch`, 'OLD');
    const { result } = await mount();
    await waitFor(() => expect(result.current.photos.lunch).toBe('OLD'));
    act(() => result.current.setSlotPhoto('lunch', 'NEW'));
    expect(result.current.photos.lunch).toBe('NEW');
    await waitFor(async () => expect(await photoGet(`slot:${today}:lunch`)).toBe('NEW'));
  });

  it('removing a slot\'s last item removes its photo; removing one of two keeps it', async () => {
    const { result } = await mount();
    act(() => {
      result.current.addItem('lunch', item('Sub', 400));
      result.current.addItem('lunch', item('Coke', 140));
    });
    await act(() => result.current.setSlotPhotoIfEmpty('lunch', 'CHICKEN'));
    act(() => result.current.removeItem('lunch', 1));
    expect(result.current.photos.lunch).toBe('CHICKEN');
    act(() => result.current.removeItem('lunch', 0));
    expect(result.current.photos.lunch).toBeUndefined();
    await waitFor(async () => expect(await photoGet(`slot:${today}:lunch`)).toBeUndefined());
  });
});

describe('the cloud check on sign-in', () => {
  const key = `slot:${today}:lunch`;

  it('downloads a missing photo of the visible week and shows it', async () => {
    cloud.files = [encodeKey(key)];
    const { result } = await mount('user-1');
    await waitFor(() => expect(result.current.photos.lunch).toBe('data:image/jpeg;base64,anBlZw=='));
    expect(cloud.downloads).toEqual([`user-1/${encodeKey(key)}`]);
    expect(localStorage.getItem(PHOTO_SYNC_KEY)).not.toBeNull();
  });

  /*
   * Regression (found in review, fixed): sign-out wiped the photo store but not
   * the daily cloud-check stamp, so signing back in the same day skipped the
   * check and every photo stayed missing until tomorrow. clearLocalData now
   * clears the stamp.
   */
  it('signing out and back in the same day brings the photos back', async () => {
    cloud.files = [encodeKey(key)];
    const { result, rerender } = await mount('user-1');
    await waitFor(() => expect(result.current.photos.lunch).toBeTruthy());
    act(() => result.current.clearLocalData());
    rerender({ uid: null });
    expect(result.current.photos.lunch).toBeUndefined();
    rerender({ uid: 'user-1' });
    await waitFor(async () => expect(await photoGet(key)).toBeTruthy());
  });

  /*
   * Regression (found in review, fixed): after a sign-out the visible week's
   * downloaded photos were not shown when the day hadn't changed, because the
   * week effect didn't re-run and refreshAdded only refreshed loaded days. Sign-
   * out now bumps photoEpoch, and refreshAdded includes the visible week.
   */
  it('after sign-out, a cloud check that does run shows the visible week again', async () => {
    cloud.files = [encodeKey(key)];
    const { result, rerender } = await mount('user-1');
    await waitFor(() => expect(result.current.photos.lunch).toBeTruthy());
    act(() => result.current.clearLocalData());
    rerender({ uid: null });
    localStorage.setItem(PHOTO_SYNC_KEY, '0'); // the last check was long ago
    rerender({ uid: 'user-1' });
    await waitFor(async () => expect(await photoGet(key)).toBeTruthy()); // downloaded again
    await waitFor(() => expect(result.current.photos.lunch).toBeTruthy());
  });
});

/* Fixes from the code review (2026-11-29). */
describe('review fixes', () => {
  const lunch = `slot:${today}:lunch`;
  beforeEach(() => {
    cloud.files = [];
    cloud.downloads = [];
    cloud.uploads = [];
    cloud.row = null;
  });

  it('never uploads over a meal photo that only the cloud holds', async () => {
    cloud.files = [encodeKey(lunch)];
    // today's cloud check already ran, so the phone has not downloaded it
    localStorage.setItem(PHOTO_SYNC_KEY, String(Date.now()));
    const { result } = await mount('user-1');
    expect(await photoGet(lunch)).toBeUndefined();
    await act(async () => { await result.current.setSlotPhotoIfEmpty('lunch', 'data:image/jpeg;base64,TkVX'); });
    // the cloud original came down instead, and nothing was uploaded over it
    expect(String(await photoGet(lunch))).not.toContain('TkVX');
    expect(cloud.uploads).toHaveLength(0);
    await waitFor(() => expect(result.current.photos.lunch).toBeTruthy());
  });

  it('saves and uploads the photo when the cloud has none either', async () => {
    localStorage.setItem(PHOTO_SYNC_KEY, String(Date.now()));
    const { result } = await mount('user-1');
    await act(async () => { await result.current.setSlotPhotoIfEmpty('lunch', 'data:image/jpeg;base64,TkVX'); });
    await waitFor(async () => expect(await photoGet(lunch)).toBe('data:image/jpeg;base64,TkVX'));
    expect(cloud.uploads).toEqual([`user-1/${encodeKey(lunch)}`]);
  });

  it('lets only one of two quick adds set the meal photo', async () => {
    const { result } = await mount(null);
    await act(async () => {
      await Promise.all([
        result.current.setSlotPhotoIfEmpty('lunch', 'data:first'),
        result.current.setSlotPhotoIfEmpty('lunch', 'data:second'),
      ]);
    });
    await waitFor(async () => expect(await photoGet(lunch)).toBe('data:first'));
  });

  it('does not bring back a photo deleted while its day was loading', async () => {
    const { result } = await mount(null);
    await act(async () => {
      result.current.setSlotPhoto('lunch', 'data:x');
      result.current.removeSlotPhoto('lunch');
      await result.current.ensurePhotos([today], true);
    });
    expect(result.current.photos.lunch).toBeUndefined();
  });

  it('takes a change saved elsewhere when the app comes back, if nothing is waiting here', async () => {
    cloud.row = { selections: { [today]: { lunch: [item('Sushi', 600)] } }, checked: { [today]: { lunch: true } } };
    const { result } = await mount('user-1');
    await waitFor(() => expect(result.current.eaten.k).toBe(600));
    // the old app (or another phone) adds dinner meanwhile
    cloud.row = { selections: { [today]: { lunch: [item('Sushi', 600)], dinner: [item('Soup', 350)] } }, checked: { [today]: { lunch: true, dinner: true } } };
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await waitFor(() => expect(result.current.eaten.k).toBe(950));
  });

  it('keeps an unsaved change here rather than taking the other copy', async () => {
    cloud.row = { selections: { [today]: { lunch: [item('Sushi', 600)] } }, checked: { [today]: { lunch: true } } };
    const { result } = await mount('user-1');
    await waitFor(() => expect(result.current.eaten.k).toBe(600));
    act(() => result.current.addItem('dinner', item('Steak', 500)));
    cloud.row = { selections: { [today]: { lunch: [item('Sushi', 600)], snack: [item('Bar', 140)] } }, checked: { [today]: { lunch: true, snack: true } } };
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await act(async () => {});
    expect(result.current.eaten.k).toBe(1100);
  });
});
