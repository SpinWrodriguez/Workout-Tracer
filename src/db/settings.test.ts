import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from './db';
import {
  COACH_MEMORY_KEY,
  DEFAULT_TRAINING,
  MAX_MAX_RPE,
  MAX_MEMORY_NOTES,
  MAX_EXERCISE_NOTE_CHARS,
  MAX_MEMORY_NOTE_CHARS,
  MIN_MAX_RPE,
  addCoachMemory,
  deleteCoachMemory,
  readExerciseNotes,
  writeExerciseNote,
  readExerciseCaps,
  writeExerciseCap,
  mergeInventory,
  mergeTraining,
  readCoachMemory,
  RETIRED_EXERCISES_KEY,
  readRetiredExercises,
  setExerciseRetired,
  withoutRetired,
  readUnofferedExercises,
  setExerciseDeleted,
} from './settings';

beforeEach(async () => {
  await db.open();
  await Promise.all(db.tables.map((table) => table.clear()));
});

/*
 * mergeTraining is the only thing standing between a hand-edited settings row
 * and the generation prompt. Every field it reads has a fallback for exactly
 * that reason, and the effort ceiling has a clamp as well: unlike a set target,
 * a nonsense value here does not look wrong on screen.
 */
describe('the effort ceiling', () => {
  it('defaults to one rep in reserve rather than to failure', () => {
    // A default nobody chose should be the sustainable one.
    expect(DEFAULT_TRAINING.maxRpe).toBe(9);
  });

  it('clamps a stored value into the range a ceiling can mean', () => {
    /* A stored 12 would reach the prompt as a ceiling above failure, which is
       no ceiling at all; a stored 2 would ask the generator for a warm-up. */
    expect(mergeTraining({ maxRpe: 12 }).maxRpe).toBe(MAX_MAX_RPE);
    expect(mergeTraining({ maxRpe: 2 }).maxRpe).toBe(MIN_MAX_RPE);
    expect(mergeTraining({ maxRpe: 8 }).maxRpe).toBe(8);
  });

  it('falls back rather than storing nonsense', () => {
    expect(mergeTraining({ maxRpe: 'hard' }).maxRpe).toBe(DEFAULT_TRAINING.maxRpe);
    expect(mergeTraining({}).maxRpe).toBe(DEFAULT_TRAINING.maxRpe);
  });
});

describe('coach memory', () => {
  it('round-trips a note with its date, and deletes by id', async () => {
    const saved = await addCoachMemory('  Back was sore; keep hinges light this week.  ');
    expect(saved.note).toBe('Back was sore; keep hinges light this week.');
    expect(saved.savedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    expect((await readCoachMemory()).map((n) => n.id)).toEqual([saved.id]);
    await deleteCoachMemory(saved.id);
    expect(await readCoachMemory()).toEqual([]);
  });

  it('drops the oldest past the cap, never the newest', async () => {
    for (let i = 0; i < MAX_MEMORY_NOTES + 3; i += 1) await addCoachMemory(`note ${i}`);
    const kept = await readCoachMemory();
    expect(kept).toHaveLength(MAX_MEMORY_NOTES);
    expect(kept[0]?.note).toBe('note 3');
    expect(kept.at(-1)?.note).toBe(`note ${MAX_MEMORY_NOTES + 2}`);
  });

  it('caps one note at a distillation, not a transcript', async () => {
    const saved = await addCoachMemory('x'.repeat(MAX_MEMORY_NOTE_CHARS * 3));
    expect(saved.note).toHaveLength(MAX_MEMORY_NOTE_CHARS);
  });

  it('reads a hand-damaged row as fewer notes, never as a crash', async () => {
    await db.settings.put({
      key: COACH_MEMORY_KEY,
      value: [{ note: 'good', id: 'a', savedAt: '2026-09-01T10:00:00Z' }, { id: 'b' }, 42, null],
    });
    const kept = await readCoachMemory();
    expect(kept).toHaveLength(1);
    expect(kept[0]?.note).toBe('good');
  });
});

describe('the lifter\'s own exercise notes', () => {
  it('round-trips a note, trims it, and deletes on empty', async () => {
    await writeExerciseNote('bb_bench_press', '  elbows in or the shoulder clicks  ');
    expect((await readExerciseNotes())['bb_bench_press']).toBe(
      'elbows in or the shoulder clicks',
    );

    await writeExerciseNote('bb_bench_press', '   ');
    expect(await readExerciseNotes()).not.toHaveProperty('bb_bench_press');
  });

  it('caps a note at the limit rather than storing an essay', async () => {
    await writeExerciseNote('bb_back_squat', 'x'.repeat(500));
    expect((await readExerciseNotes())['bb_back_squat']).toHaveLength(MAX_EXERCISE_NOTE_CHARS);
  });
});

describe('form caps', () => {
  it('round-trips a cap and lifts it on undefined', async () => {
    await writeExerciseCap('cb_chop', 45);
    expect(await readExerciseCaps()).toEqual({ cb_chop: 45 });

    await writeExerciseCap('cb_chop', undefined);
    expect(await readExerciseCaps()).toEqual({});
  });

  it('drops a garbage row rather than capping at NaN', async () => {
    await db.settings.put({ key: 'exerciseCaps', value: { cb_chop: 'heavy', bb_bench_press: 60 } });
    expect(await readExerciseCaps()).toEqual({ bb_bench_press: 60 });
  });
});

describe('the 1.5 kg plate that never existed', () => {
  it('reads a stored 1.5 as the 1.25 the rack actually holds', () => {
    const merged = mergeInventory({ plates: [{ kg: 20, pairs: 1 }, { kg: 1.5, pairs: 2 }] });
    expect(merged.plates).toEqual([
      { kg: 20, pairs: 1 },
      { kg: 1.25, pairs: 2 },
    ]);
  });

  it('folds a mapped 1.5 into an existing 1.25 row instead of duplicating it', () => {
    const merged = mergeInventory({
      plates: [
        { kg: 1.25, pairs: 2 },
        { kg: 1.5, pairs: 2 },
      ],
    });
    expect(merged.plates).toEqual([{ kg: 1.25, pairs: 4 }]);
  });
});

describe('retired exercises', () => {
  it('stores a set of ids and takes one back out', async () => {
    expect(await readRetiredExercises()).toEqual([]);
    await setExerciseRetired('bb_deadlift', true);
    await setExerciseRetired('sm_squat', true);
    // Retiring twice is still one entry.
    await setExerciseRetired('bb_deadlift', true);
    expect(await readRetiredExercises()).toEqual(['bb_deadlift', 'sm_squat']);

    await setExerciseRetired('bb_deadlift', false);
    expect(await readRetiredExercises()).toEqual(['sm_squat']);
  });

  it('ignores a hand-edited row that is not a list of ids', async () => {
    await db.settings.put({ key: RETIRED_EXERCISES_KEY, value: ['ok', 3, '', null] });
    expect(await readRetiredExercises()).toEqual(['ok']);
    await db.settings.put({ key: RETIRED_EXERCISES_KEY, value: 'bb_deadlift' });
    expect(await readRetiredExercises()).toEqual([]);
  });

  it('leaves only the choosable exercises', () => {
    const rows = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
    expect(withoutRetired(rows, ['b']).map((row) => row.id)).toEqual(['a', 'c']);
    expect(withoutRetired(rows, [])).toBe(rows);
  });
});

describe('deleted exercises', () => {
  it('joins the retired ones in what is never offered', async () => {
    await setExerciseRetired('sm_squat', true);
    await setExerciseDeleted('bb_deadlift', true);
    await setExerciseDeleted('sm_squat', true);
    expect((await readUnofferedExercises()).sort()).toEqual(['bb_deadlift', 'sm_squat']);
    await setExerciseDeleted('bb_deadlift', false);
    expect(await readUnofferedExercises()).toEqual(['sm_squat']);
  });
});
