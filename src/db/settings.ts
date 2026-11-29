import { db } from './db';
import { DEFAULT_INVENTORY, clearLadderCache, type Inventory } from '../lib/loadable';

/* -------------------------------------------------------------------------- */
/*  Settings are key-value rows so a new one never needs a schema bump.        */
/*  Reads merge over the defaults, so a partially written row still boots.     */
/* -------------------------------------------------------------------------- */

export const INVENTORY_KEY = 'inventory';
/*
 * The lifter's standing instructions to the model, in their own words. Kept in
 * the database rather than localStorage, unlike the API key: this is real user
 * content that belongs in a backup and should follow them to another device.
 * The key is a secret and stays device-local; a goal is not.
 */
export const AI_INSTRUCTIONS_KEY = 'aiInstructions';
export const AI_INSTRUCTIONS_MAX = 1200;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Merged over DEFAULT_INVENTORY so a hand-edited or partial row still works. */
export function mergeInventory(value: unknown): Inventory {
  if (!isRecord(value)) return DEFAULT_INVENTORY;
  const plates = Array.isArray(value.plates)
    ? value.plates
        .filter(isRecord)
        /* Spec §2's typo, corrected at the rack: the small plates are 1.25 kg,
           not 1.5. Inventories saved before the correction still carry the
           1.5 row and a saved row outlives every seed edit, so it is mapped
           here on read — the rack has no 1.5 plate for it to be. */
        .map((p) => ({
          kg: Number(p.kg) === 1.5 ? 1.25 : Number(p.kg),
          pairs: Math.round(Number(p.pairs)),
        }))
        .filter((p) => Number.isFinite(p.kg) && p.kg > 0 && Number.isFinite(p.pairs) && p.pairs > 0)
        /* The mapping can leave two rows of the same size (an old 1.5 next to
           a real 1.25); one row per size, pairs summed. */
        .reduce<{ kg: number; pairs: number }[]>((rows, p) => {
          const row = rows.find((r) => r.kg === p.kg);
          if (row) row.pairs += p.pairs;
          else rows.push(p);
          return rows;
        }, [])
    : DEFAULT_INVENTORY.plates;
  const kettlebells = Array.isArray(value.kettlebells)
    ? value.kettlebells.map(Number).filter((kg) => Number.isFinite(kg) && kg > 0)
    : DEFAULT_INVENTORY.kettlebells;
  /* Rows saved before bands existed have no key at all, and those installs
     should wake up with the default rack rather than an empty band drawer. */
  const bands = Array.isArray(value.bands)
    ? value.bands.map(Number).filter((kg) => Number.isFinite(kg) && kg > 0)
    : DEFAULT_INVENTORY.bands;
  /* Same backfill for the adjustable dumbbells, added later still. */
  const dumbbells = Array.isArray(value.dumbbells)
    ? value.dumbbells.map(Number).filter((kg) => Number.isFinite(kg) && kg > 0)
    : DEFAULT_INVENTORY.dumbbells;
  const bars = isRecord(value.barWeights) ? value.barWeights : {};
  return {
    plates: plates.length ? plates : DEFAULT_INVENTORY.plates,
    kettlebells,
    barWeights: {
      free_bar: Number(bars.free_bar) || DEFAULT_INVENTORY.barWeights.free_bar,
      smith: Number(bars.smith) || DEFAULT_INVENTORY.barWeights.smith,
    },
    cableStackKg: Number(value.cableStackKg) || DEFAULT_INVENTORY.cableStackKg,
    cableStepKg: Number(value.cableStepKg) || DEFAULT_INVENTORY.cableStepKg,
    bands,
    dumbbells,
  };
}

export async function readInventory(): Promise<Inventory> {
  const row = await db.settings.get(INVENTORY_KEY);
  return mergeInventory(row?.value);
}

export async function writeInventory(inventory: Inventory): Promise<void> {
  await db.settings.put({ key: INVENTORY_KEY, value: inventory });
  // The ladder cache is keyed on the inventory, but drop it anyway so a stale
  // entry can never outlive an edit.
  clearLadderCache();
}

/* -------------------------------------------------------------------------- */
/*  Training preferences: set once, rarely changed, so they live in Settings   */
/*  rather than on the block screen. Anything whose answer is always the same  */
/*  is a setting, not a choice.                                               */
/* -------------------------------------------------------------------------- */

export const TRAINING_KEY = 'training';

export interface TrainingPrefs {
  /** ISO weekdays a round is typically played. Sat is 6, Sun is 7. */
  golfWeekdays: number[];
  weeklySetTarget: number;
  sessionMinutes: number;
  /**
   * The hardest a working set should be, as RPE. 8 leaves two reps in reserve,
   * 9 leaves one, 10 is failure.
   *
   * A ceiling rather than a target, and a setting rather than a habit: the
   * generator and the coach are both told it, so "leave two in the tank" is a
   * constraint on what gets built instead of something to remember on the
   * fourth set of a session that is already going badly.
   */
  maxRpe: number;
}

/** What the ceiling may be set to. 7 is easy work; below that is a warm-up. */
export const MIN_MAX_RPE = 7;
export const MAX_MAX_RPE = 10;

export const DEFAULT_TRAINING: TrainingPrefs = {
  golfWeekdays: [6],
  weeklySetTarget: 33,
  sessionMinutes: 40,
  /* 9 — one rep in reserve on the hardest set. Not 10: training to failure
     every set is what the standing instructions already ask against, and a
     default nobody chose should be the sustainable one. */
  maxRpe: 9,
};

export function mergeTraining(value: unknown): TrainingPrefs {
  if (!isRecord(value)) return DEFAULT_TRAINING;
  const golfWeekdays = Array.isArray(value.golfWeekdays)
    ? value.golfWeekdays
        .map(Number)
        .filter((day) => Number.isInteger(day) && day >= 1 && day <= 7)
    : DEFAULT_TRAINING.golfWeekdays;
  const target = Number(value.weeklySetTarget);
  const minutes = Number(value.sessionMinutes);
  const rpe = Number(value.maxRpe);
  return {
    golfWeekdays,
    weeklySetTarget:
      Number.isFinite(target) && target > 0 ? Math.round(target) : DEFAULT_TRAINING.weeklySetTarget,
    sessionMinutes:
      Number.isFinite(minutes) && minutes > 0
        ? Math.round(minutes)
        : DEFAULT_TRAINING.sessionMinutes,
    /* Clamped rather than trusted: a stored 12 would reach the prompt as a
       ceiling above failure, which is no ceiling at all. */
    maxRpe: Number.isFinite(rpe)
      ? Math.min(MAX_MAX_RPE, Math.max(MIN_MAX_RPE, Math.round(rpe)))
      : DEFAULT_TRAINING.maxRpe,
  };
}

export async function readTraining(): Promise<TrainingPrefs> {
  const row = await db.settings.get(TRAINING_KEY);
  return mergeTraining(row?.value);
}

export async function writeTraining(prefs: TrainingPrefs): Promise<void> {
  await db.settings.put({ key: TRAINING_KEY, value: prefs });
}

/* -------------------------------------------------------------------------- */
/*  When the nutrition data was last pulled. Excluded from the backup: it is a */
/*  fact about this device, not about the training.                           */
/* -------------------------------------------------------------------------- */

export const LAST_SYNC_KEY = 'lastWeightSync';

export async function readLastSync(): Promise<string | undefined> {
  const row = await db.settings.get(LAST_SYNC_KEY);
  return typeof row?.value === 'string' ? row.value : undefined;
}

export async function writeLastSync(at: string): Promise<void> {
  await db.settings.put({ key: LAST_SYNC_KEY, value: at });
}

/**
 * Free text describing what the lifter is training for. Read on every
 * generation, so changing it changes the next workout with no other action —
 * which is the point: goals drift, and a stale instruction is worse than none.
 */
export async function readAiInstructions(): Promise<string> {
  const row = await db.settings.get(AI_INSTRUCTIONS_KEY);
  return typeof row?.value === 'string' ? row.value : '';
}

export async function writeAiInstructions(text: string): Promise<void> {
  const trimmed = text.trim().slice(0, AI_INSTRUCTIONS_MAX);
  if (trimmed) await db.settings.put({ key: AI_INSTRUCTIONS_KEY, value: trimmed });
  else await db.settings.delete(AI_INSTRUCTIONS_KEY);
}

/* -------------------------------------------------------------------------- */
/*  What the last generation cost.                                            */
/*                                                                            */
/*  Written because "it feels slow" and "it looks cheap" are not measurements. */
/*  The output token count is the latency story on a thinking model, and the   */
/*  cache read tells you whether the 11k-token library is being re-billed on   */
/*  every call. Both were invisible until this existed.                       */
/* -------------------------------------------------------------------------- */

export const LAST_MODEL_CALL_KEY = 'lastModelCall';

export interface LastModelCall {
  at: string;
  /** How many round trips the validator needed. More than one is a retry. */
  attempts: number;
  ms: number;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
}

export async function readLastModelCall(): Promise<LastModelCall | undefined> {
  const row = await db.settings.get(LAST_MODEL_CALL_KEY);
  const value = row?.value;
  if (!isRecord(value)) return undefined;
  const at = typeof value.at === 'string' ? value.at : undefined;
  if (!at) return undefined;
  const num = (key: string): number | undefined => {
    const raw = value[key];
    return typeof raw === 'number' && Number.isFinite(raw) ? raw : undefined;
  };
  return {
    at,
    attempts: num('attempts') ?? 1,
    ms: num('ms') ?? 0,
    inputTokens: num('inputTokens'),
    outputTokens: num('outputTokens'),
    cacheReadTokens: num('cacheReadTokens'),
    cacheWriteTokens: num('cacheWriteTokens'),
  };
}

export async function writeLastModelCall(call: LastModelCall): Promise<void> {
  await db.settings.put({ key: LAST_MODEL_CALL_KEY, value: call });
}

/* -------------------------------------------------------------------------- */
/*  The workout currently in progress.                                        */
/*                                                                            */
/*  Everything else in the app works on a draft that touches Dexie only when   */
/*  saved, which is right for a screen you either finish or abandon. It was    */
/*  wrong for the screen you leave to look something up: Close threw the       */
/*  session away and Save wrote it down as finished, so there was no way to    */
/*  step out mid-workout and come back.                                       */
/*                                                                            */
/*  One row, because there is one workout at a time. Cleared on save and on a  */
/*  deliberate discard, and on nothing else.                                  */
/* -------------------------------------------------------------------------- */

export const ACTIVE_SESSION_KEY = 'activeSession';

export interface ActiveSession {
  /** The SessionDraft, opaque here: this module stores it, it does not read it. */
  draft: unknown;
  /**
   * When the session began, in epoch millis. Persisted so the recorded duration
   * survives leaving the screen — timing from the remount would report a
   * forty-minute session as five.
   */
  startedAt: number;
  /** For the resume bar: what to call it without loading the whole draft. */
  label?: string;
  savedAt: string;
}

export async function readActiveSession(): Promise<ActiveSession | undefined> {
  const row = await db.settings.get(ACTIVE_SESSION_KEY);
  const value = row?.value;
  if (!isRecord(value) || value.draft === undefined) return undefined;
  const startedAt = Number(value.startedAt);
  return {
    draft: value.draft,
    startedAt: Number.isFinite(startedAt) ? startedAt : Date.now(),
    label: typeof value.label === 'string' ? value.label : undefined,
    savedAt: typeof value.savedAt === 'string' ? value.savedAt : new Date().toISOString(),
  };
}

export async function writeActiveSession(
  session: Omit<ActiveSession, 'savedAt'>,
): Promise<void> {
  await db.settings.put({
    key: ACTIVE_SESSION_KEY,
    value: { ...session, savedAt: new Date().toISOString() },
  });
}

export async function clearActiveSession(): Promise<void> {
  await db.settings.delete(ACTIVE_SESSION_KEY);
}

/* -------------------------------------------------------------------------- */
/*  The coach conversation.                                                   */
/*                                                                            */
/*  It lived in component state, so closing the sheet — or the PWA being       */
/*  reloaded, which iOS does whenever it feels like it — threw away the        */
/*  thread. Every follow-up then started from nothing, which is the one thing  */
/*  a conversation cannot survive: "what about the other one" has no referent. */
/*                                                                            */
/*  One row, like the active session, and stored opaquely for the same reason: */
/*  the shape of a turn belongs to aiCoach.ts, and a second copy of it here    */
/*  would be a second thing to keep in step.                                   */
/* -------------------------------------------------------------------------- */

export const COACH_CHAT_KEY = 'coachChat';

export interface StoredCoachChat {
  /** CoachTurn[], opaque here: this module stores it, it does not read it. */
  turns: unknown[];
  /** The footnote for each assistant turn, so a resumed one keeps its sources. */
  notes?: unknown;
  savedAt: string;
}

export async function readCoachChat(): Promise<StoredCoachChat | undefined> {
  const row = await db.settings.get(COACH_CHAT_KEY);
  const value = row?.value;
  if (!isRecord(value) || !Array.isArray(value.turns)) return undefined;
  return {
    turns: value.turns,
    notes: value.notes,
    savedAt: typeof value.savedAt === 'string' ? value.savedAt : new Date().toISOString(),
  };
}

export async function writeCoachChat(chat: Omit<StoredCoachChat, 'savedAt'>): Promise<void> {
  await db.settings.put({
    key: COACH_CHAT_KEY,
    value: { ...chat, savedAt: new Date().toISOString() },
  });
}

export async function clearCoachChat(): Promise<void> {
  await db.settings.delete(COACH_CHAT_KEY);
}

/* -------------------------------------------------------------------------- */
/*  Coach memory: what the lifter asked the coach to keep.                    */
/*                                                                            */
/*  The chat thread is a transcript — trimmed to eight turns, deliberately     */
/*  left out of backups, gone with the device. These notes are the opposite:   */
/*  short, distilled, dated facts the lifter explicitly asked to keep ("save   */
/*  this", "remember my back"), stored where the backup exports them and       */
/*  shown to the coach in every conversation after.                           */
/* -------------------------------------------------------------------------- */

export const COACH_MEMORY_KEY = 'coachMemory';

export interface MemoryNote {
  id: string;
  /** ISO date-time the note was saved — the date is part of the memory. */
  savedAt: string;
  note: string;
}

/** Enough for a year of deliberate saves; old enough to forget past that. */
export const MAX_MEMORY_NOTES = 40;
/** A note is a distillation. Past this it is a transcript wearing a hat. */
export const MAX_MEMORY_NOTE_CHARS = 600;

function parseMemory(value: unknown): MemoryNote[] {
  if (!Array.isArray(value)) return [];
  const out: MemoryNote[] = [];
  for (const row of value) {
    if (!isRecord(row)) continue;
    if (typeof row.note !== 'string' || !row.note.trim()) continue;
    out.push({
      id: typeof row.id === 'string' && row.id ? row.id : `m_${out.length}`,
      savedAt: typeof row.savedAt === 'string' ? row.savedAt : new Date().toISOString(),
      note: row.note.trim().slice(0, MAX_MEMORY_NOTE_CHARS),
    });
  }
  return out;
}

/** Oldest first, the order they were saved. */
export async function readCoachMemory(): Promise<MemoryNote[]> {
  const row = await db.settings.get(COACH_MEMORY_KEY);
  return parseMemory(row?.value);
}

async function writeCoachMemory(notes: MemoryNote[]): Promise<void> {
  await db.settings.put({ key: COACH_MEMORY_KEY, value: notes });
}

/** Appends one note, dropping the oldest past the cap, and returns it. */
export async function addCoachMemory(text: string): Promise<MemoryNote> {
  const note: MemoryNote = {
    id: `m_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    savedAt: new Date().toISOString(),
    note: text.trim().slice(0, MAX_MEMORY_NOTE_CHARS),
  };
  const kept = [...(await readCoachMemory()), note].slice(-MAX_MEMORY_NOTES);
  await writeCoachMemory(kept);
  return note;
}

export async function deleteCoachMemory(id: string): Promise<void> {
  const kept = (await readCoachMemory()).filter((note) => note.id !== id);
  await writeCoachMemory(kept);
}

/* -------------------------------------------------------------------------- */
/*  The lifter's own words about an exercise.                                 */
/*                                                                            */
/*  "Elbows in or the shoulder clicks" is worth more than any seeded cue,      */
/*  because it is about THIS body. Shown in the session next to the cues, and  */
/*  carried into the generator's library so a movement's quirk becomes data    */
/*  every future workout is built around. Rides in backups like any setting.   */
/* -------------------------------------------------------------------------- */

export const EXERCISE_NOTES_KEY = 'exerciseNotes';
export const MAX_EXERCISE_NOTE_CHARS = 200;

export async function readExerciseNotes(): Promise<Record<string, string>> {
  const row = await db.settings.get(EXERCISE_NOTES_KEY);
  if (!isRecord(row?.value)) return {};
  const out: Record<string, string> = {};
  for (const [id, note] of Object.entries(row.value)) {
    if (typeof note === 'string' && note.trim()) out[id] = note.slice(0, MAX_EXERCISE_NOTE_CHARS);
  }
  return out;
}

/** Writes one note; an emptied note is deleted rather than stored as ''. */
export async function writeExerciseNote(exerciseId: string, note: string): Promise<void> {
  const notes = await readExerciseNotes();
  const trimmed = note.trim().slice(0, MAX_EXERCISE_NOTE_CHARS);
  if (trimmed) notes[exerciseId] = trimmed;
  else delete notes[exerciseId];
  await db.settings.put({ key: EXERCISE_NOTES_KEY, value: notes });
}

/* -------------------------------------------------------------------------- */
/*  Retired exercises.                                                        */
/*                                                                            */
/*  Off the shelf, not out of the record. A retired exercise is never offered  */
/*  to the generators, the coach's search or the add-exercise pickers' main    */
/*  list — but its sets stay logged and charted, and it can come back with one */
/*  tap. Deleting it instead would orphan every SetLog that names it.         */
/* -------------------------------------------------------------------------- */

export const RETIRED_EXERCISES_KEY = 'retiredExercises';

export async function readRetiredExercises(): Promise<string[]> {
  const row = await db.settings.get(RETIRED_EXERCISES_KEY);
  if (!Array.isArray(row?.value)) return [];
  return [...new Set(row.value.filter((id): id is string => typeof id === 'string' && id !== ''))];
}

export async function setExerciseRetired(exerciseId: string, retired: boolean): Promise<void> {
  const current = new Set(await readRetiredExercises());
  if (retired) current.add(exerciseId);
  else current.delete(exerciseId);
  await db.settings.put({ key: RETIRED_EXERCISES_KEY, value: [...current].sort() });
}

/** What the generators may choose from: everything not retired. */
export function withoutRetired<T extends { id: string }>(
  exercises: T[],
  retired: Iterable<string>,
): T[] {
  const out = new Set(retired);
  return out.size === 0 ? exercises : exercises.filter((exercise) => !out.has(exercise.id));
}

/* -------------------------------------------------------------------------- */
/*  Deleted exercises.                                                        */
/*                                                                            */
/*  A tombstone, not a row deletion, for two reasons. The seed puts every      */
/*  curated exercise back on each boot, so a deleted row would return the      */
/*  next time the app opened. And History reads an exercise's name, load mode */
/*  and cable multiplier from its row: a set logged against a missing row     */
/*  would chart as a raw id at the wrong weight. So the row stays, and every  */
/*  list that OFFERS exercises leaves it out — pickers, generators, the       */
/*  coach — while everything that READS the past keeps finding it.            */
/*                                                                            */
/*  Only an exercise no workout holds can be deleted; the screen enforces it,  */
/*  because a workout that still programs it would otherwise show a name      */
/*  nobody can add again.                                                     */
/* -------------------------------------------------------------------------- */

export const DELETED_EXERCISES_KEY = 'deletedExercises';

export async function readDeletedExercises(): Promise<string[]> {
  const row = await db.settings.get(DELETED_EXERCISES_KEY);
  if (!Array.isArray(row?.value)) return [];
  return [...new Set(row.value.filter((id): id is string => typeof id === 'string' && id !== ''))];
}

export async function setExerciseDeleted(exerciseId: string, deleted: boolean): Promise<void> {
  const current = new Set(await readDeletedExercises());
  if (deleted) current.add(exerciseId);
  else current.delete(exerciseId);
  await db.settings.put({ key: DELETED_EXERCISES_KEY, value: [...current].sort() });
}

/** Everything the generators and the coach must not offer: retired or deleted. */
export async function readUnofferedExercises(): Promise<string[]> {
  const [retired, deleted] = await Promise.all([readRetiredExercises(), readDeletedExercises()]);
  return [...new Set([...retired, ...deleted])];
}

/* -------------------------------------------------------------------------- */
/*  Form caps: the heaviest an exercise goes before it stops being itself.    */
/*                                                                            */
/*  The ladder says what the rack can MAKE; this says what the lifter can use. */
/*  A cable chop past ~45 kg turns into a shoulder-and-arm heave and stops     */
/*  training the trunk, so "go up" is wrong advice there however clean the    */
/*  last session's reps were. Set by the lifter (from the coaching line or    */
/*  the exercise sheet), never inferred, and once set the progression engine   */
/*  never suggests a weight above it — it progresses the set instead. Rides in */
/*  backups and sync like any setting.                                        */
/* -------------------------------------------------------------------------- */

export const EXERCISE_CAPS_KEY = 'exerciseCaps';

export async function readExerciseCaps(): Promise<Record<string, number>> {
  const row = await db.settings.get(EXERCISE_CAPS_KEY);
  if (!isRecord(row?.value)) return {};
  const out: Record<string, number> = {};
  for (const [id, raw] of Object.entries(row.value)) {
    const kg = Number(raw);
    if (Number.isFinite(kg) && kg > 0) out[id] = kg;
  }
  return out;
}

/** Sets one exercise's cap; undefined (or a non-positive number) lifts it. */
export async function writeExerciseCap(exerciseId: string, kg: number | undefined): Promise<void> {
  const caps = await readExerciseCaps();
  if (kg !== undefined && Number.isFinite(kg) && kg > 0) caps[exerciseId] = kg;
  else delete caps[exerciseId];
  await db.settings.put({ key: EXERCISE_CAPS_KEY, value: caps });
}
