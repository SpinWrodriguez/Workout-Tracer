/* -------------------------------------------------------------------------- */
/*  What the coach can look up for itself.                                    */
/*                                                                            */
/*  The exercise library is 73 rows and about 6,200 tokens. Sending it with    */
/*  every question would cost more than the question and would still be the    */
/*  wrong shape: most questions need one exercise, not all of them.           */
/*                                                                            */
/*  So it is not sent. The model asks, and these run on the device against     */
/*  the same IndexedDB every screen reads. Nothing goes to a server for this:  */
/*  the library and the logs are already here, and a copy in Supabase would    */
/*  be a second thing to keep in step for no gain.                            */
/*                                                                            */
/*  Every tool that touches training data is read-only. A model cannot log a  */
/*  set, move a workout or change a weight — the worst a wrong lookup can do   */
/*  is describe something that is not there. The one write is save_memory,     */
/*  and it is scoped to match: it can only APPEND a short dated note to the    */
/*  coach's own memory, a list the lifter can read and delete in Settings.     */
/*  Nothing the generators or the screens compute reads from it.               */
/* -------------------------------------------------------------------------- */

import { db } from '../db/db';
import {
  MAX_MEMORY_NOTE_CHARS,
  addCoachMemory,
  readExerciseCaps,
  readInventory,
  readUnofferedExercises,
  withoutRetired,
} from '../db/settings';
import { barWeightFor, ladderFor } from './loadable';
import { suggestProgression } from './progression';
import { MUSCLE_BY_ID } from '../db/seed/muscles';
import type { Exercise, MovementPattern, MuscleId, SetLog } from '../db/types';
import { effectiveKg } from './load';
import { estimate1RM } from './stats';
import { isTimed } from './repUnit';
import { FOOD_TOOL_NAMES, runFoodTool } from './coachFood';

/*
 * The patterns, listed here rather than imported: this is the enum the model
 * is offered, and it has to be exactly the set stored on an exercise. Typed as
 * MovementPattern[] so adding a pattern to the type fails the build here
 * instead of silently narrowing what the coach can search for.
 */
const PATTERNS: MovementPattern[] = [
  'squat',
  'hinge',
  'push_h',
  'push_v',
  'pull_h',
  'pull_v',
  'carry',
  'core',
  'rotation',
];

/** Rows one search may return. Enough to choose from, not enough to be a dump. */
const SEARCH_LIMIT = 12;
/** Sessions one history call may return. */
const HISTORY_LIMIT = 8;

/*
 * Tool definitions, wire-shaped.
 *
 * Kept deliberately plain: `name`, `description`, `input_schema` and nothing
 * else. The last unknown key sent to this API — a `name` inside
 * `output_config.format` — was rejected outright rather than ignored, and 438
 * green tests could not see it because they all stub the transport.
 */
export const COACH_TOOLS: unknown[] = [
  {
    name: 'search_exercises',
    description:
      'Find exercises in the lifter\'s own library by name, movement pattern or muscle. ' +
      'The library is only what their garage gym can actually do, so anything not ' +
      'returned here is not available to them. Returns at most ' +
      `${SEARCH_LIMIT} rows.`,
    input_schema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Part of an exercise name.' },
        pattern: {
          type: 'string',
          enum: PATTERNS,
          description: 'Movement pattern to filter to.',
        },
        muscle: { type: 'string', description: 'Muscle id, e.g. quads, lats, chest.' },
      },
    },
  },
  {
    name: 'exercise_detail',
    description:
      'Everything the app knows about one exercise: how it is loaded, what it trains, ' +
      'its rep or time range, and its grip and spinal load. Use it before advising on ' +
      'an exercise rather than assuming a standard version of it.',
    input_schema: {
      type: 'object',
      properties: { exerciseId: { type: 'string' } },
      required: ['exerciseId'],
    },
  },
  {
    name: 'exercise_history',
    description:
      'The lifter\'s logged sessions for one exercise, most recent first: date, sets ' +
      'done, the top set, and an estimated one-rep max from it. Use this for any claim ' +
      'about whether a lift is moving — never guess a trend.',
    input_schema: {
      type: 'object',
      properties: {
        exerciseId: { type: 'string' },
        sessions: {
          type: 'integer',
          description: `How many recent sessions to return, up to ${HISTORY_LIMIT}.`,
        },
      },
      required: ['exerciseId'],
    },
  },
  {
    name: 'session_detail',
    description:
      'One logged session, set by set: what was done, at what weight, for how many reps, ' +
      'at what RIR, plus what was programmed and never started. Identify it by date ' +
      '(YYYY-MM-DD, as given in recentSessions) or by id. Use it whenever the question ' +
      'is about a particular workout — how it went, what to change next time — rather ' +
      'than about one exercise over time.',
    input_schema: {
      type: 'object',
      properties: {
        date: { type: 'string', description: 'The session date, YYYY-MM-DD.' },
        sessionId: { type: 'string' },
      },
    },
  },
  {
    name: 'food_log',
    description:
      'What they ate, from the Food side: one day, or up to 14 days ending on it, meal by ' +
      'meal with each item\'s kcal and macros (eyeballed items marked), the day\'s eaten ' +
      'totals, its activity and its deficit (burn setting + activity − eaten). Meals not ' +
      'marked eaten are a plan, not food eaten.',
    input_schema: {
      type: 'object',
      properties: {
        date: { type: 'string', description: 'The last day to return, YYYY-MM-DD. Defaults to today.' },
        days: { type: 'integer', description: 'How many days ending on date, 1 to 14. Defaults to 1.' },
      },
    },
  },
  {
    name: 'food_library',
    description:
      'Their whole saved-meal and ingredient library, ranked by protein per 100 kcal, with ' +
      'kcal and macros per serving (ingredients per their stated amount, e.g. per 60 g). ' +
      'Ingredient facts are personal ground truth. Call it with no query when choosing what ' +
      'to suggest: a name search misses good foods whose names do not say what they are.',
    input_schema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Only to check one food: words that must all appear in its name.' },
        kind: { type: 'string', enum: ['meal', 'ingredient'], description: 'Only meals or only ingredients.' },
      },
    },
  },
  {
    name: 'food_trend',
    description:
      'The cut over time: for each of the last weeks, logged days and the average kcal, ' +
      'protein, activity and deficit; weekday vs weekend kcal over 28 days; the burn that ' +
      'would have held their weight steady over 4, 8 and 12 weeks (flagging water-shift ' +
      'events inside the window); the weight 7-day average and 4-week rate; waist.',
    input_schema: {
      type: 'object',
      properties: {
        weeks: { type: 'integer', description: 'How many weeks back, this week first, 1 to 12. Defaults to 4.' },
      },
    },
  },
  {
    name: 'food_check',
    description:
      'The day with food added, worked out by the app: totals before and after, what is ' +
      'left of each target (negative means over), and the net. Call it before suggesting ' +
      'food and quote its numbers — never your own sums. Name saved foods exactly as ' +
      'food_library lists them (macros come from the library); for anything else give kcal, ' +
      'protein, carbs and fat. Compare options with one call each.',
    input_schema: {
      type: 'object',
      properties: {
        foods: {
          type: 'array',
          description: 'The foods to add.',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              servings: { type: 'number', description: 'Defaults to 1.' },
              kcal: { type: 'number' },
              protein: { type: 'number' },
              carbs: { type: 'number' },
              fat: { type: 'number' },
            },
            required: ['name'],
          },
        },
        date: { type: 'string', description: 'YYYY-MM-DD. Defaults to today.' },
      },
      required: ['foods'],
    },
  },
  {
    name: 'save_memory',
    description:
      'Save one short note to your own long-term memory. The note is stored with ' +
      "today's date, survives app reinstalls and rides in the lifter's backups, and " +
      'is shown to you in every future conversation. Call it ONLY when the lifter ' +
      'asks you to remember or save something — "save this", "remember that my back ' +
      'was sore" — never on your own initiative, and never for routine chat. Write ' +
      'the note yourself: distil what matters — the fact, the decision and its ' +
      'reason — into one to three plain sentences, not a transcript. At most ' +
      `${MAX_MEMORY_NOTE_CHARS} characters.`,
    input_schema: {
      type: 'object',
      properties: {
        note: {
          type: 'string',
          description: 'The distilled note to keep. Plain sentences, no quotes of the chat.',
        },
      },
      required: ['note'],
    },
  },
];

export const COACH_TOOL_NAMES = [
  'search_exercises',
  'exercise_detail',
  'exercise_history',
  'session_detail',
  ...FOOD_TOOL_NAMES,
  'save_memory',
];

const muscleName = (id: MuscleId): string => MUSCLE_BY_ID[id]?.name ?? id;

function asRecord(input: unknown): Record<string, unknown> {
  return typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {};
}

function asText(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim().toLowerCase() : undefined;
}

/* --- the tools ------------------------------------------------------------ */

function searchExercises(exercises: Exercise[], input: unknown): unknown {
  const args = asRecord(input);
  const query = asText(args.query);
  const pattern = asText(args.pattern);
  const muscle = asText(args.muscle);

  const matches = exercises.filter((exercise) => {
    if (query && !exercise.name.toLowerCase().includes(query)) return false;
    if (pattern && exercise.pattern !== pattern) return false;
    if (muscle) {
      const muscles = [...exercise.primaryMuscles, ...exercise.secondaryMuscles];
      // Matched on the id and the readable name, because a model asking for a
      // muscle will as happily say "lower back" as "lower_back".
      const hit = muscles.some(
        (id) => id === muscle || muscleName(id).toLowerCase() === muscle,
      );
      if (!hit) return false;
    }
    return true;
  });

  return {
    found: matches.length,
    returned: Math.min(matches.length, SEARCH_LIMIT),
    exercises: matches.slice(0, SEARCH_LIMIT).map((exercise) => ({
      id: exercise.id,
      name: exercise.name,
      station: exercise.station,
      pattern: exercise.pattern,
      trains: exercise.primaryMuscles.map(muscleName),
    })),
  };
}

async function exerciseDetail(exercises: Exercise[], input: unknown): Promise<unknown> {
  const id = asRecord(input).exerciseId;
  const exercise = exercises.find((row) => row.id === id);
  if (!exercise) return { error: `No exercise with id ${String(id)}.` };
  /* The bar in the garage, from Settings. The seeded 20 was being reported to
     the coach as fact, so it would work a load out on a bar that is not the
     one being lifted. */
  const inventory = await readInventory();
  return {
    id: exercise.id,
    name: exercise.name,
    station: exercise.station,
    attachment: exercise.attachment,
    pattern: exercise.pattern,
    primary: exercise.primaryMuscles.map(muscleName),
    secondary: exercise.secondaryMuscles.map(muscleName),
    // Seconds for a hold or a carry, reps for everything else. Printing reps
    // against a plank is wrong in the prescription and wrong here.
    unit: isTimed(exercise) ? 'seconds' : 'reps',
    range: [exercise.repMin, exercise.repMax],
    restSeconds: exercise.restSeconds,
    loadMode: exercise.loadMode,
    barWeightKg: barWeightFor(exercise, inventory),
    loadMultiplier: exercise.loadMultiplier,
    gripLoad: exercise.gripLoad,
    spinalLoad: exercise.spinalLoad,
    skill: exercise.skillLevel,
    isHinge: exercise.isHinge,
    isExplosive: exercise.isExplosive,
    isMobility: exercise.isMobility,
  };
}

/** The heaviest working set of a session, by what it actually loaded. */
function topSetOf(sets: SetLog[], exercise: Exercise) {
  let best: { set: SetLog; kg?: number } | undefined;
  for (const set of sets) {
    const kg = effectiveKg(exercise, set.weightKg) ?? set.effectiveKg;
    if (!best) best = { set, kg };
    else if ((kg ?? 0) > (best.kg ?? 0)) best = { set, kg };
    else if ((kg ?? 0) === (best.kg ?? 0) && set.reps > best.set.reps) best = { set, kg };
  }
  return best;
}

async function exerciseHistory(exercises: Exercise[], input: unknown): Promise<unknown> {
  const args = asRecord(input);
  const id = args.exerciseId;
  const exercise = exercises.find((row) => row.id === id);
  if (!exercise || typeof id !== 'string') {
    return { error: `No exercise with id ${String(id)}.` };
  }
  const asked = Number(args.sessions);
  const wanted = Number.isFinite(asked) && asked > 0 ? Math.min(asked, HISTORY_LIMIT) : 5;

  const sets = await db.setLog.where('exerciseId').equals(id).toArray();
  if (sets.length === 0) return { exerciseId: id, name: exercise.name, sessions: [] };

  const bySession = new Map<string, SetLog[]>();
  for (const set of sets) {
    const rows = bySession.get(set.sessionId);
    if (rows) rows.push(set);
    else bySession.set(set.sessionId, [set]);
  }

  /* The range the plan prescribes, so 60x15 reads as three reps past a 5-12
     range rather than "top of the range" (eval, 2026-12-04). */
  const prescribed = (await db.blockExercise.where('exerciseId').equals(id).toArray())[0];
  const [inventoryNow, capsNow] = await Promise.all([readInventory(), readExerciseCaps()]);
  const low = prescribed?.repRangeLow ?? exercise.repMin;
  const high = prescribed?.repRangeHigh ?? exercise.repMax;
  const sessions = await db.session.bulkGet([...bySession.keys()]);
  /* What the app itself prescribes next, by the same rule the workout screen
     uses: 60x15 against an 8-10 range was called a stall when the rule says
     "go up" (eval, 2026-12-04). */
  const dateOf = new Map(sessions.filter((s) => s !== undefined).map((s) => [s!.id, s!.date]));
  const appNext = (() => {
    try {
      return suggestProgression({
        ladder: ladderFor(exercise, inventoryNow),
        history: sets.map((s) => ({ sessionId: s.sessionId, date: dateOf.get(s.sessionId) ?? '', weightKg: s.weightKg, reps: s.reps, rir: s.rir, rpe: s.rpe })),
        repRangeLow: low, repRangeHigh: high,
        timed: isTimed(exercise), band: exercise.loadMode === 'band',
        capKg: capsNow[id],
      });
    } catch {
      return undefined;
    }
  })();
  const dated = sessions
    .map((session, index) => ({ session, id: [...bySession.keys()][index] }))
    .filter((row) => row.session !== undefined)
    .sort((a, b) => (b.session?.date ?? '').localeCompare(a.session?.date ?? ''))
    .slice(0, wanted);

  return {
    exerciseId: id,
    name: exercise.name,
    unit: isTimed(exercise) ? 'seconds' : 'reps',
    ...(low && high ? { prescribedRange: `${low}-${high}` } : {}),
    ...(appNext ? { appNextSession: { outcome: appNext.outcome, ...(appNext.suggestedKg !== undefined ? { kg: appNext.suggestedKg } : {}), why: appNext.reason } } : {}),
    sessions: dated.map((row) => {
      const rows = bySession.get(row.id ?? '') ?? [];
      const top = topSetOf(rows, exercise);
      const kg = top?.kg;
      return {
        date: row.session?.date,
        workout: row.session?.daySlotName,
        setsDone: rows.length,
        /* The top set as loaded and as it counts. A single cable pulley moves
           half the stack, so the two are not the same number and comparing
           the wrong one across stations is how a "PR" appears from nothing. */
        topSet: top
          ? {
              weightKg: top.set.weightKg,
              effectiveKg: kg,
              reps: top.set.reps,
              ...(low && high ? { vsRange: top.set.reps > high ? 'above' : top.set.reps < low ? 'below' : 'within' } : {}),
              rir: top.set.rir,
              estimated1RM: kg !== undefined ? Math.round(estimate1RM(kg, top.set.reps)) : undefined,
            }
          : undefined,
      };
    }),
  };
}

/**
 * One session, set by set.
 *
 * The set rows are what the lifter actually did; `plannedSets` is what the
 * workout asked for, and the difference between them is the one thing no set
 * log can tell you — a workout planned and never started leaves no row at all.
 */
async function sessionDetail(exercises: Exercise[], input: unknown): Promise<unknown> {
  const args = asRecord(input);
  const id = typeof args.sessionId === 'string' ? args.sessionId : undefined;
  const date = typeof args.date === 'string' ? args.date.slice(0, 10) : undefined;

  const session = id
    ? await db.session.get(id)
    : date
      ? (await db.session.where('date').equals(date).toArray()).sort((a, b) =>
          a.id.localeCompare(b.id),
        )[0]
      : undefined;
  if (!session) {
    return { error: `No session ${id ?? date ?? '(nothing asked for)'}. Dates are YYYY-MM-DD.` };
  }

  const sets = await db.setLog.where('sessionId').equals(session.id).toArray();
  const byExercise = new Map<string, SetLog[]>();
  for (const set of sets) {
    const rows = byExercise.get(set.exerciseId);
    if (rows) rows.push(set);
    else byExercise.set(set.exerciseId, [set]);
  }

  const planned = session.plannedSets ?? {};
  /* Programmed and never touched. Reported by name, because an id is not a
     thing the lifter would recognise in an answer. */
  const untouched = Object.keys(planned)
    .filter((exerciseId) => !byExercise.has(exerciseId))
    .map((exerciseId) => exercises.find((row) => row.id === exerciseId)?.name ?? exerciseId);

  return {
    id: session.id,
    date: session.date,
    workout: session.daySlotName,
    minutes: session.durationMin,
    setsDone: sets.length,
    setsPlanned:
      Object.values(planned).reduce((sum, n) => sum + n, 0) || undefined,
    notStarted: untouched.length > 0 ? untouched : undefined,
    exercises: [...byExercise].map(([exerciseId, rows]) => {
      const exercise = exercises.find((row) => row.id === exerciseId);
      const ordered = [...rows].sort((a, b) => a.setNo - b.setNo);
      return {
        name: exercise?.name ?? exerciseId,
        exerciseId,
        unit: exercise && isTimed(exercise) ? 'seconds' : 'reps',
        plannedSets: planned[exerciseId],
        sets: ordered.map((set) => ({
          weightKg: set.weightKg,
          /* What it actually loaded: a single cable pulley moves half the
             stack, so the number on the machine is not the number that counts. */
          effectiveKg: exercise ? (effectiveKg(exercise, set.weightKg) ?? set.effectiveKg) : set.effectiveKg,
          reps: set.reps,
          rir: set.rir,
        })),
      };
    }),
  };
}

/* --- the seam the loop calls ---------------------------------------------- */

export interface ToolOutcome {
  /** JSON for the tool_result block. Always a string, never a thrown error. */
  content: string;
  isError: boolean;
}

/**
 * Runs one tool call. Never throws: a failed tool has to come back as a result
 * the model can read and work around, because the alternative is a conversation
 * that dies halfway with the user watching a spinner.
 */
/**
 * The one write. Append-only, capped, dated by the app rather than the model,
 * and the lifter can read and delete every note in Settings — so the worst a
 * wrong call can do is store a note that was not worth keeping.
 */
async function saveMemory(input: unknown): Promise<ToolOutcome> {
  const note = asRecord(input).note;
  if (typeof note !== 'string' || !note.trim()) {
    return {
      content: JSON.stringify({ error: 'save_memory needs a non-empty `note` string.' }),
      isError: true,
    };
  }
  const saved = await addCoachMemory(note);
  return {
    content: JSON.stringify({
      saved: { on: saved.savedAt.slice(0, 10), note: saved.note },
    }),
    isError: false,
  };
}

export async function runCoachTool(
  name: string,
  input: unknown,
  exercises: Exercise[],
): Promise<ToolOutcome> {
  try {
    if (name === 'search_exercises') {
      /* Retired and deleted exercises are off the shelf: the coach cannot suggest what it
         cannot find. Detail and history still answer for them by id. */
      const choosable = withoutRetired(exercises, await readUnofferedExercises());
      return { content: JSON.stringify(searchExercises(choosable, input)), isError: false };
    }
    if (name === 'exercise_detail') {
      return { content: JSON.stringify(await exerciseDetail(exercises, input)), isError: false };
    }
    if (name === 'exercise_history') {
      return { content: JSON.stringify(await exerciseHistory(exercises, input)), isError: false };
    }
    if (name === 'session_detail') {
      return { content: JSON.stringify(await sessionDetail(exercises, input)), isError: false };
    }
    if ((FOOD_TOOL_NAMES as readonly string[]).includes(name)) {
      const out = await runFoodTool(name, input);
      return { content: JSON.stringify(out), isError: typeof out === 'object' && out !== null && 'error' in out };
    }
    if (name === 'save_memory') {
      return await saveMemory(input);
    }
    return { content: JSON.stringify({ error: `No tool named ${name}.` }), isError: true };
  } catch (cause) {
    return {
      content: JSON.stringify({
        error: cause instanceof Error ? cause.message : String(cause),
      }),
      isError: true,
    };
  }
}
