import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/* Unconfigured, so the device-key path is the one under test. Without this the
   edge branch is taken and the stubbed fetch below is never called. */
vi.mock('./supabaseSource', () => ({
  isSupabaseConfigured: () => false,
  getSupabase: async () => undefined,
}));

import { db } from '../db/db';
import { seedDatabase } from '../db/seed';
import { addCoachMemory, readTraining, writeTraining } from '../db/settings';
import { weekdayOf } from './golf';
import { EXERCISES } from '../db/seed/exercises';
import { writeApiKey } from './askModel';
import { shiftIso, todayIso, weekStart } from './format';
import { writePlan, writeSchedule } from './program';
import { writeRotation } from './rotation';
import {
  MAX_TOOL_ROUNDS,
  MEMORY_TURNS,
  askCoach,
  buildCoachContext,
  parseTurns,
  trimTurns,
  weekLabelOf,
  type CoachTurn,
} from './aiCoach';

/*
 * The loop, and the promise the whole feature rests on: the exercise library
 * is never sent. Everything else here — one user message per round of
 * results, a bounded number of rounds, an assistant turn replayed unchanged —
 * exists because getting it wrong is invisible until the bill or the latency
 * says so.
 */

const store = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, String(value)),
    removeItem: (key: string) => void store.delete(key),
    clear: () => store.clear(),
  },
});

interface Body {
  system: { text: string }[];
  messages: { role: string; content: unknown }[];
  tools: { name: string }[];
  output_config: Record<string, unknown>;
}

/*
 * A reply as the wire actually delivers it. The coach streams, so a plain JSON
 * body would test a path production does not take — and writing the fixtures
 * as whole messages and encoding them here is what proves the assembler puts
 * back exactly the turn that was sent, tool arguments split across deltas and
 * all.
 */
function sseBody(reply: {
  content?: Record<string, unknown>[];
  stop_reason?: string;
  usage?: { input_tokens?: number; output_tokens?: number };
}): ReadableStream<Uint8Array> {
  const events: unknown[] = [
    { type: 'message_start', message: { usage: { input_tokens: reply.usage?.input_tokens } } },
  ];
  (reply.content ?? []).forEach((block, index) => {
    if (block.type === 'tool_use') {
      events.push({
        type: 'content_block_start',
        index,
        content_block: { type: 'tool_use', id: block.id, name: block.name, input: {} },
      });
      // Split, because that is how arguments arrive: JSON in pieces.
      const json = JSON.stringify(block.input ?? {});
      const cut = Math.ceil(json.length / 2);
      for (const piece of [json.slice(0, cut), json.slice(cut)]) {
        events.push({
          type: 'content_block_delta',
          index,
          delta: { type: 'input_json_delta', partial_json: piece },
        });
      }
    } else if (block.type === 'text') {
      events.push({
        type: 'content_block_start',
        index,
        content_block: { type: 'text', text: '' },
      });
      events.push({
        type: 'content_block_delta',
        index,
        delta: { type: 'text_delta', text: String(block.text ?? '') },
      });
    } else {
      events.push({ type: 'content_block_start', index, content_block: block });
    }
    events.push({ type: 'content_block_stop', index });
  });
  events.push({
    type: 'message_delta',
    delta: { stop_reason: reply.stop_reason },
    usage: { output_tokens: reply.usage?.output_tokens },
  });
  events.push({ type: 'message_stop' });

  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const event of events) {
        controller.enqueue(encoder.encode(`event: x\ndata: ${JSON.stringify(event)}\n\n`));
      }
      controller.close();
    },
  });
}

/** Replies in order, recording every body it was sent. */
function transport(replies: Parameters<typeof sseBody>[0][]) {
  const sent: Body[] = [];
  const fetchImpl = (async (_url: string, init: { body: string }) => {
    sent.push(JSON.parse(init.body) as Body);
    const reply = replies[sent.length - 1] ?? { content: [{ type: 'text', text: 'done' }] };
    return {
      ok: true,
      status: 200,
      body: sseBody(reply),
      json: async () => reply,
      text: async () => '',
    } as unknown as Response;
  }) as unknown as typeof fetch;
  return { fetchImpl, sent };
}

const says = (text: string) => ({
  content: [{ type: 'text', text }],
  stop_reason: 'end_turn',
  usage: { input_tokens: 700, output_tokens: 120 },
});

const asksFor = (calls: { id: string; name: string; input: unknown }[]) => ({
  content: [
    { type: 'thinking', thinking: '' },
    ...calls.map((call) => ({ type: 'tool_use', ...call })),
  ],
  stop_reason: 'tool_use',
  usage: { input_tokens: 700, output_tokens: 90 },
});

beforeEach(async () => {
  await db.open();
  await Promise.all(db.tables.map((table) => table.clear()));
  await seedDatabase();
  store.clear();
  writeApiKey('sk-ant-test');
});

const ask = async (
  replies: Parameters<typeof sseBody>[0][],
  question = 'is my squat moving?',
  onText?: (delta: string) => void,
) => {
  const { fetchImpl, sent } = transport(replies);
  const context = await buildCoachContext(EXERCISES);
  const answer = await askCoach({
    question,
    turns: [],
    exercises: EXERCISES,
    context,
    onText,
    fetchImpl,
  });
  return { answer, sent };
};

describe('what the coach is sent', () => {
  it('never sends the exercise library', async () => {
    /* Seeded with a real workout, because an empty database would pass this
       test for the wrong reason. What the coach is told is the three exercises
       in this week's plan — not the seventy-three it could choose from. */
    await db.blockExercise.bulkPut(
      ['bb_back_squat', 'bb_rdl', 'cb_pallof_press'].map((exerciseId, order) => ({
        blockId: 'block_1',
        exerciseId,
        daySlot: 'A' as const,
        targetSets: 3,
        repRangeLow: 8,
        repRangeHigh: 10,
        order,
      })),
    );

    const { sent } = await ask([says('Yes, 5kg in three weeks.')]);
    const system = sent[0]?.system[0]?.text ?? '';

    /* The whole reason the tools exist. The library is ~6,200 tokens and a
       question does not need 73 exercises to answer — it needs one. */
    const leaked = EXERCISES.filter((exercise) => system.includes(exercise.name));
    expect(leaked.map((exercise) => exercise.id).sort()).toEqual([
      'bb_back_squat',
      'bb_rdl',
      'cb_pallof_press',
    ]);
    // And no ids at all, which is how a pasted payload would show up.
    expect(system).not.toContain('bb_back_squat"');
    expect(system).not.toContain('loadMultiplier');
  });

  it('keeps the always-sent context small enough not to think about', async () => {
    const { sent } = await ask([says('ok')]);
    const system = sent[0]?.system[0]?.text ?? '';
    /* Roughly four characters to a token, so this is about 1,300 tokens of
       rules and context on an empty database — a fraction of one library, and
       the whole reason a question costs a fraction of a cent.

       The ceiling has moved five times, each time for a rule that fixed a
       wrong answer or added a capability: which week the question is about,
       never working a weekday out from a date, what the effort ceiling means,
       memory, the month of context, and the rest-day rule — an answer called
       Sunday gym-rest while Sunday's session sat in the very list it was
       sent, because it reasoned from its own narrative instead of re-reading.
       It is a budget, not a target — raise it when a rule earns it and not to
       make room for prose. Sixth raise: the plan, so the coach reads the
       week's dates as a forecast and the order as the thing that matters.
       Seventh: what today's screen shows and how a skip is counted, after
       it named a different workout for today and called a tired lifter
       ill. Eighth: the weight log as weekly averages, after it said "no
       weight history" to a lifter with a hundred weigh-ins. Ninth: form
       caps, after the workout screen said "go up" on a chop the lifter
       could not load further without turning it into an arm heave. Tenth:
       what they ate, after "I'm still hungry" got "eat to satisfy it" on a
       day already over its calorie target. Eleventh: the food coach folded
       in (2026-12-04) — one coach for training and food, its reading rules
       here and its data behind three lookups rather than in every prompt.
       Twelfth: checking a rule against what a session held, and soreness as
       recovery, after a sore-legs answer claimed a Friday of squats and RDLs
       "respected" a no-heavy-spinal-load rule and missed when DOMS peaks.
       Thirteenth: a graded eval round (2026-12-04) — the goal read from
       their notes, rules judged by what they protect, the scale's burn over
       the setting, lifts judged inside their rep range. Later eval rounds
       added planned events read both ways, water shifts that expire, and
       hunger once protein is met. Then cut back hard (2026-12-04): the rules
       that eval added and that did not move the score went, the data stayed;
       the user wants short answers and a cheap prompt. Keep it under 9,000. */
    expect(system.length).toBeLessThan(9000);
  });

  it('licenses general training knowledge, not just a read of the data', async () => {
    const { sent } = await ask([says('ok')]);
    const system = sent[0]?.system[0]?.text ?? '';
    /* Found by using it: asked what a good per-muscle set range was, it said
       the app does not hand it one and offered to flag gaps instead. The rule
       against inventing numbers ABOUT THEIR TRAINING had gagged the general
       knowledge that is most of why anyone asks. */
    expect(system).toMatch(/General training knowledge is yours to give/);
    expect(system).toMatch(/Declining to answer a training question/);
    /* And it had learnt to punt to the Program screen, which is a real
       boundary for writing a workout and not a reason to dodge a question. */
    expect(system).toMatch(/Never use the Program screen, or anything else in the app, as a reason not to answer/);
  });

  it("keeps the training coach's plain tone for food questions too", async () => {
    /* One coach since 2026-12-04. The food coach's strict, blunt persona was
       tried for both and the user chose the training coach's tone instead. */
    const { sent } = await ask([says('ok')]);
    const system = sent[0]?.system[0]?.text ?? '';
    expect(system).toMatch(/a strength coach and a sports dietitian in one/);
    expect(system).not.toMatch(/blunt|rationalising/i);
  });

  it('adds up a food suggestion, chooses protein by density, and says activity calories are estimates', async () => {
    /* From an assessed answer (2026-12-04): it called cheese and porridge a fit
       for "14 g carbs left" with 22 g of carbs in the porridge, missed the
       casein shake in the library, and leaned on estimated activity calories
       without saying so. Principles, not thresholds, as the user asked. */
    const { sent } = await ask([says('ok')]);
    const system = sent[0]?.system[0]?.text ?? '';
    expect(system).toMatch(/run any food you suggest through food_check and quote its numbers/);
    expect(system).toMatch(/whole library by protein per calorie/);
    expect(system).toMatch(/Activity calories and the burn setting are estimates/);
  });

  it('offers every lookup and no output schema', async () => {
    const { sent } = await ask([says('ok')]);
    expect(sent[0]?.tools.map((tool) => tool.name)).toEqual([
      'search_exercises',
      'exercise_detail',
      'exercise_history',
      'session_detail',
      'food_log',
      'food_library',
      'food_trend',
      'food_check',
      'save_memory',
    ]);
    /* A schema would bar the tool_use blocks this shape exists for. `effort`
       is thinking depth and still applies. */
    expect(sent[0]?.output_config.format).toBeUndefined();
    // medium since 2026-12-04: the user chose Sonnet at medium over a bigger model
    expect(sent[0]?.output_config.effort).toBe('medium');
  });

  it('says where the app\'s own numbers come from, so it does not invent one', async () => {
    const { sent } = await ask([says('ok')]);
    const system = sent[0]?.system[0]?.text ?? '';
    /* Found by using it: asked what the weekly set target was for, it
       explained that the app derives it from recovery capacity and session
       count — which is not a thing the app does — and tied it to the
       under-the-floor flag, which is a different rule with fixed numbers.
       Both were invented to fill a gap in what it had been told. */
    expect(system).toMatch(/lifter sets it themselves/);
    expect(system).toMatch(/Nothing derives it/);
    /* And the shortfall list is measured against a share of that target, not
       the 8-set floor from the literature — two numbers that used to be one
       sentence apart and got conflated. */
    expect(system).toMatch(/musclesUnderTheirShare is measured against fairSharePerMuscle/);
    expect(system).toMatch(/spread evenly over the 18 muscles/);
    expect(system).toMatch(/floor from the literature is 8/);
    expect(system).toMatch(/Never explain one of the app's numbers by inventing/);
  });

  it('tells it what the app already knows, so it does not ask', async () => {
    await db.session.put({
      id: 's1',
      blockId: 'block_1',
      daySlot: 'A',
      daySlotName: 'Lower + Core',
      date: '2026-01-05',
      durationMin: 38,
    });
    const { sent } = await ask([says('ok')]);
    const system = sent[0]?.system[0]?.text ?? '';
    expect(system).toContain('Lower + Core');
    expect(system).toContain('weeklySetTarget');
  });
});

describe('running a lookup', () => {
  it('executes the tool and sends the result back under its own id', async () => {
    await db.session.put({ id: 's1', blockId: 'block_1', daySlot: 'A', date: '2026-01-05' });
    await db.setLog.put({
      sessionId: 's1',
      exerciseId: 'bb_back_squat',
      setNo: 1,
      weightKg: 100,
      reps: 5,
    });

    const { answer, sent } = await ask([
      asksFor([{ id: 'tu_1', name: 'exercise_history', input: { exerciseId: 'bb_back_squat' } }]),
      says('Up 5kg since last month.'),
    ]);

    expect(answer.text).toBe('Up 5kg since last month.');
    expect(answer.toolCalls).toEqual(['exercise_history']);

    const results = sent[1]?.messages.at(-1) as { role: string; content: { tool_use_id: string; content: string }[] };
    expect(results.role).toBe('user');
    expect(results.content[0]?.tool_use_id).toBe('tu_1');
    // Answered from the database, not from anything the model supplied.
    expect(results.content[0]?.content).toContain('100');
  });

  it('replays the assistant turn unchanged, thinking blocks included', async () => {
    const { sent } = await ask([
      asksFor([{ id: 'tu_1', name: 'search_exercises', input: { pattern: 'hinge' } }]),
      says('Romanian deadlift.'),
    ]);
    const assistant = sent[1]?.messages.find((message) => message.role === 'assistant');
    /* Echoed back as it arrived. Rebuilding it from the text would drop the
       thinking block, which the API asks to see again on the same model. */
    expect(assistant?.content).toEqual([
      { type: 'thinking', thinking: '' },
      { type: 'tool_use', id: 'tu_1', name: 'search_exercises', input: { pattern: 'hinge' } },
    ]);
  });

  it('answers two lookups in one message rather than one each', async () => {
    const { sent } = await ask([
      asksFor([
        { id: 'tu_1', name: 'exercise_detail', input: { exerciseId: 'bb_back_squat' } },
        { id: 'tu_2', name: 'exercise_detail', input: { exerciseId: 'bb_deadlift' } },
      ]),
      says('Both are heavy spinal work.'),
    ]);
    const last = sent[1]?.messages.at(-1) as { content: unknown[] };
    /* Splitting them teaches the model to stop asking in parallel, which turns
       a two-lookup answer into two extra round trips the user waits through. */
    expect(last.content).toHaveLength(2);
    expect(sent[1]?.messages.filter((message) => message.role === 'user')).toHaveLength(2);
  });

  it('sends a failed tool back as an error the model can work around', async () => {
    const { sent, answer } = await ask([
      asksFor([{ id: 'tu_1', name: 'no_such_tool', input: {} }]),
      says('I could not look that up.'),
    ]);
    const results = sent[1]?.messages.at(-1) as { content: { is_error?: boolean }[] };
    expect(results.content[0]?.is_error).toBe(true);
    // The conversation carries on rather than dying mid-answer.
    expect(answer.text).toBe('I could not look that up.');
  });
});

describe('streaming the answer', () => {
  it('hands over each piece as it arrives, not just the finished reply', async () => {
    const deltas: string[] = [];
    const { answer } = await ask(
      [
        asksFor([{ id: 'tu_1', name: 'exercise_history', input: { exerciseId: 'bb_back_squat' } }]),
        says('Up 5kg. Keep going.'),
      ],
      'is my squat moving?',
      (delta) => deltas.push(delta),
    );

    /* The point of streaming: something to read before the answer is
       finished. A lookup makes this two serial round trips, so the wait is
       long enough to matter. */
    expect(deltas.join('')).toBe('Up 5kg. Keep going.');
    expect(answer.text).toBe('Up 5kg. Keep going.');
  });

  it('does not stream the thinking, which arrives empty anyway', async () => {
    const deltas: string[] = [];
    await ask([says('Fine.')], 'how am I doing?', (delta) => deltas.push(delta));
    // `display` defaults to omitted on this model, so a thinking block carries
    // no text — and prose is the only thing a reader wants mid-answer.
    expect(deltas).toEqual(['Fine.']);
  });
});

describe('when it will not stop asking', () => {
  it('stops after a bounded number of rounds', async () => {
    const forever = Array.from({ length: 10 }, (_, index) =>
      asksFor([{ id: `tu_${index}`, name: 'search_exercises', input: {} }]),
    );
    const { answer, sent } = await ask(forever);

    /* Each round is a whole round trip. Left unbounded this is a spinner that
       never resolves and a bill that keeps growing. */
    expect(sent).toHaveLength(MAX_TOOL_ROUNDS + 1);
    expect(answer.rounds).toBe(MAX_TOOL_ROUNDS + 1);
    expect(answer.text).toContain('ran out of lookups');
  });

  it('adds up what the whole answer cost, not just the last round', async () => {
    const { answer } = await ask([
      asksFor([{ id: 'tu_1', name: 'search_exercises', input: {} }]),
      says('Right.'),
    ]);
    expect(answer.usage.inputTokens).toBe(1400);
    expect(answer.usage.outputTokens).toBe(210);
  });
});

describe('earlier answers in a kept thread', () => {
  it('go back as their text, never their thinking blocks', async () => {
    /* Sonnet 5.5 binds a thinking block to the exact conversation that
       produced it, and the oldest turns are trimmed away, so an old block
       replayed into a shorter history could be refused (2026-12-04). */
    const { fetchImpl, sent } = transport([says('Fine.')]);
    const context = await buildCoachContext(EXERCISES);
    await askCoach({
      question: 'and now?',
      turns: [
        { role: 'user', text: 'earlier' },
        { role: 'assistant', text: 'Earlier answer.', content: [{ type: 'thinking', thinking: '', signature: 'sig' }, { type: 'text', text: 'Earlier answer.' }] },
      ],
      exercises: EXERCISES,
      context,
      fetchImpl,
    });
    const assistant = sent[0]?.messages.find((m) => m.role === 'assistant');
    expect(assistant?.content).toBe('Earlier answer.');
    expect(JSON.stringify(sent[0]?.messages)).not.toContain('thinking');
  });
});

describe('when the model cannot be reached', () => {
  it('reports it and keeps the conversation as it was', async () => {
    const failing = (async () => {
      throw new Error('network down');
    }) as unknown as typeof fetch;
    const context = await buildCoachContext(EXERCISES);
    const answer = await askCoach({
      question: 'anything',
      turns: [{ role: 'user', text: 'earlier' }],
      exercises: EXERCISES,
      context,
      fetchImpl: failing,
    });
    expect(answer.error).toContain('network down');
    expect(answer.text).toBeUndefined();
    // The failed question is not written into the history it would replay.
    expect(answer.turns).toEqual([{ role: 'user', text: 'earlier' }]);
  });
});

describe('a conversation that is kept', () => {
  const said = (text: string): CoachTurn => ({
    role: 'assistant',
    text,
    content: [{ type: 'text', text }],
  });
  const asked = (text: string): CoachTurn => ({ role: 'user', text });

  /** n exchanges: a question and its answer, numbered. */
  const thread = (n: number): CoachTurn[] =>
    Array.from({ length: n }, (_, i) => [asked(`q${i}`), said(`a${i}`)]).flat();

  it('keeps the recent end of a long thread', () => {
    /* The thread outlives the sheet now, so without a cap every question
       would re-bill a fortnight of chat. */
    const { turns, dropped } = trimTurns(thread(10));
    expect(turns).toHaveLength(MEMORY_TURNS);
    expect(dropped).toBe(20 - MEMORY_TURNS);
    expect(turns[turns.length - 1]?.text).toBe('a9');
  });

  it('never starts on a reply, which the API rejects outright', () => {
    for (let length = 1; length <= 12; length += 1) {
      const { turns } = trimTurns(thread(6).slice(0, length), 3);
      if (turns.length > 0) expect(turns[0]?.role, `length ${length}`).toBe('user');
    }
  });

  it('leaves a short thread exactly as it is', () => {
    const short = thread(2);
    expect(trimTurns(short)).toEqual({ turns: short, dropped: 0 });
  });

  it('reads back only what is actually a turn', () => {
    /* Stored JSON is not a type. A row from an older build has to come back
       as a shorter conversation, not as a crash in the sheet. */
    expect(parseTurns(parseTurns(thread(2)))).toEqual(thread(2));
    expect(parseTurns(undefined)).toEqual([]);
    expect(parseTurns([null, 7, 'hello'])).toEqual([]);
    // A question with no text, and a reply with no blocks to replay.
    expect(parseTurns([{ role: 'user' }, { role: 'assistant', text: 'a' }])).toEqual([]);
  });

  it('drops a leading reply on the way back in', () => {
    const stored = [said('a0'), asked('q1'), said('a1')];
    expect(parseTurns(stored).map((turn) => turn.text)).toEqual(['q1', 'a1']);
  });

  it('replays the trimmed thread, not the whole of it', async () => {
    const { fetchImpl, sent } = transport([says('ok')]);
    const context = await buildCoachContext(EXERCISES);
    await askCoach({
      question: 'and the other one?',
      turns: thread(10),
      exercises: EXERCISES,
      context,
      fetchImpl,
    });
    // The trimmed thread plus the new question, starting on a question.
    expect(sent[0]?.messages).toHaveLength(MEMORY_TURNS + 1);
    expect(sent[0]?.messages[0]?.role).toBe('user');
  });
});

describe('which week the question is about', () => {
  /*
   * The Program screen has arrows on it, and planning next week from this one
   * is the normal way to use it. The coach floats over that screen but is not
   * part of it, so it read the current week whatever was on show: asked on a
   * Sunday about the week being planned, it answered about the empty week
   * ending that evening.
   */
  const nextWeek = () => shiftIso(weekStart(todayIso()), 7);

  /** One workout, placed on a date, so a week has something in it to read. */
  async function planWorkoutOn(date: string, name: string) {
    await writeSchedule('block_1', { A: { intensity: 'heavy', name } });
    await db.blockExercise.bulkPut(
      ['bb_back_squat', 'bb_rdl'].map((exerciseId, order) => ({
        blockId: 'block_1',
        exerciseId,
        daySlot: 'A' as const,
        targetSets: 3,
        repRangeLow: 8,
        repRangeHigh: 10,
        order,
      })),
    );
    await writePlan('block_1', { [date]: 'A' });
  }

  it('reads the week it is given, not the one today falls in', async () => {
    const monday = nextWeek();
    await planWorkoutOn(monday, 'Next Monday squats');

    const context = await buildCoachContext(EXERCISES, monday);
    const week = context.payload.week as Record<string, unknown>;

    expect(week.starting).toBe(`Mon ${monday}`);
    expect(week.viewing).toMatch(/future week/);
    // And the workout reads as belonging to that week, on its real date.
    const workouts = week.workouts as {
      name: string;
      date?: string;
      weekday?: string;
      placed: boolean;
    }[];
    const placed = workouts.find((row) => row.date === monday);
    expect(placed?.placed).toBe(true);
    /* Named, not left to be worked out. Asked which day 2026-09-07 is, a model
       answers confidently and lands a day out — which is exactly what happened:
       Monday's workout came back as Sunday's, and the read of the whole split
       followed from there. */
    expect(placed?.weekday).toBe('Mon');
  });

  it('tells the coach about a running plan: the order, what is next, how far in', async () => {
    await writeSchedule('block_1', {
      A: { intensity: 'heavy', name: 'Lower' },
      B: { intensity: 'heavy', name: 'Push' },
    });
    await db.blockExercise.bulkPut([
      { blockId: 'block_1', exerciseId: 'bb_back_squat', daySlot: 'A' as const, targetSets: 3, repRangeLow: 8, repRangeHigh: 10, order: 0 },
      { blockId: 'block_1', exerciseId: 'bb_bench_press', daySlot: 'B' as const, targetSets: 3, repRangeLow: 8, repRangeHigh: 10, order: 0 },
    ]);
    const start = weekStart(todayIso());
    await writeRotation('block_1', { order: ['A', 'B'], trainingDays: [1, 3, 5], start, weeks: 8 });

    const context = await buildCoachContext(EXERCISES);
    const plan = context.payload.plan as Record<string, unknown>;
    expect(plan).toMatchObject({ weekOf: 1, weeks: 8, order: [{ workout: 'Lower', lastDone: 'not yet in this plan' }, { workout: 'Push', lastDone: 'not yet in this plan' }], next: 'Lower', then: ['Push'], usualDays: ['Mon', 'Wed', 'Fri'] });
    expect(plan.starts).toBe(`Mon ${start}`);
    /* What today's screen says, and the count of skipped workouts: the two
       facts it argued with the screen about. 'rest' on a day the plan has
       nothing for; both are numbers it must read, not work out. */
    expect(['Lower', 'Push', 'rest']).toContain(plan.today);
    expect(typeof plan.behind).toBe('number');
    expect(plan.dropped).toBe(0);
    // And the prompt says how to read it.
    const { sent } = await ask([says('ok')]);
    const system = sent[0]?.system[0]?.text ?? '';
    expect(system).toMatch(/plan\.next is what they do next/);
    expect(system).toMatch(/plan\.today is what the app shows for today/);
    expect(system).toMatch(/ill or tired only when they or memory said so/);
  });

  it('is the current week when nothing is open', async () => {
    const context = await buildCoachContext(EXERCISES);
    const week = context.payload.week as Record<string, unknown>;

    expect(week.starting).toContain(weekStart(todayIso()));
    expect(week.viewing).toBe('the current week');
  });

  it('does not claim a workout is in a week it is not in', async () => {
    /* The bug this guards: a workout placed next week showing up as next to
       today's date because the plan was resolved against the wrong week. */
    const monday = nextWeek();
    await planWorkoutOn(monday, 'Next Monday squats');

    const thisWeek = await buildCoachContext(EXERCISES);
    const workouts = (thisWeek.payload.week as { workouts: { placed: boolean }[] }).workouts;
    expect(workouts.every((row) => !row.placed)).toBe(true);
  });

  it('tells the model the week may not be the current one', async () => {
    // Otherwise it reads `week` as "this week" and contradicts the screen.
    const { sent } = await ask([says('ok')]);
    const system = sent[0]?.system[0]?.text ?? '';
    expect(system).toMatch(/week they are LOOKING AT/);
  });
});

describe('what the coach remembers', () => {
  it('carries saved notes into every context, dated with their weekday', async () => {
    await addCoachMemory('Back was sore after deadlifts; agreed to keep hinges light for a week.');
    const context = await buildCoachContext(EXERCISES);
    const memory = context.payload.memory as { on: string; note: string }[];
    expect(memory).toHaveLength(1);
    expect(memory[0]?.note).toContain('keep hinges light');
    // "Last week" is how it will be asked for back, so the date carries its day.
    expect(memory[0]?.on).toMatch(/^(Mon|Tue|Wed|Thu|Fri|Sat|Sun) \d{4}-\d{2}-\d{2}$/);
  });

  it('sends the newest notes when there are too many to send whole', async () => {
    for (let i = 0; i < 30; i += 1) {
      await addCoachMemory(`Note number ${i}: ${'padding '.repeat(20)}`);
    }
    const context = await buildCoachContext(EXERCISES);
    const memory = context.payload.memory as { on: string; note: string }[];
    expect(memory.length).toBeLessThan(30);
    // Newest first: the most recent conversation is the most likely referent.
    expect(memory[0]?.note).toContain('Note number 29');
  });

  it('forbids counting rest days from the conversation instead of the list', async () => {
    /* Seen live: same thread, ten minutes apart — one answer correctly listed
       Sunday's Arms and Accessories, the next claimed "last session Thu" and
       called the weekend gym-rest. The session was in the context both times;
       the model reasoned from its own narrative instead of re-reading. */
    const { sent } = await ask([says('ok')]);
    const system = sent[0]?.system[0]?.text ?? '';
    expect(system).toContain('READ recentSessions[0]');
    expect(system).toContain('calling any day a rest day');
  });

  it('tells the model what memory is and when it may write to it', async () => {
    const { sent } = await ask([says('ok')]);
    const system = sent[0]?.system[0]?.text ?? '';
    expect(system).toContain('save_memory');
    expect(system).toContain('only when asked');
  });
});

describe('the month the coach can see', () => {
  const session = (id: string, date: string) =>
    db.session.put({ id, blockId: 'block_1', daySlot: 'A', daySlotName: 'Lower', date, durationMin: 40 });

  it('carries every session of the last month, not just the last six headlines', async () => {
    for (let i = 0; i < 8; i += 1) await session(`s_${i}`, shiftIso(todayIso(), -(i * 3 + 2)));
    const context = await buildCoachContext(EXERCISES);
    const rows = context.payload.recentSessions as { date: string }[];
    expect(rows.length).toBe(8); // 8 sessions inside 30 days — all of them
    expect(rows.some((row) => row.date === shiftIso(todayIso(), -23))).toBe(true);
  });

  it('leaves the archive out once the month is populated', async () => {
    for (let i = 0; i < 6; i += 1) await session(`s_${i}`, shiftIso(todayIso(), -(i * 4 + 1)));
    await session('s_ancient', shiftIso(todayIso(), -45));
    const context = await buildCoachContext(EXERCISES);
    const rows = context.payload.recentSessions as { date: string }[];
    expect(rows.some((row) => row.date === shiftIso(todayIso(), -45))).toBe(false);
  });

  it('still shows the last six after a layoff, or the logbook reads as empty', async () => {
    await session('s_old', shiftIso(todayIso(), -45));
    const context = await buildCoachContext(EXERCISES);
    const rows = context.payload.recentSessions as { date: string }[];
    expect(rows.some((row) => row.date === shiftIso(todayIso(), -45))).toBe(true);
  });

  it('sees the actual rounds — the month behind and the fortnight booked ahead', async () => {
    await db.golfDay.put({ date: shiftIso(todayIso(), -10), status: 'played', holes: 18 });
    await db.golfDay.put({ date: shiftIso(todayIso(), 10), status: 'planned', holes: 18 });
    await db.golfDay.put({ date: shiftIso(todayIso(), -40), status: 'played', holes: 18 });
    const context = await buildCoachContext(EXERCISES);
    const rounds = context.payload.golfRounds as { date: string; upcoming: boolean }[];
    expect(rounds).toHaveLength(2);
    expect(rounds.find((row) => row.date === shiftIso(todayIso(), 10))?.upcoming).toBe(true);
    expect(rounds.find((row) => row.date === shiftIso(todayIso(), -10))?.upcoming).toBe(false);
  });

  it("names the last days' exercises with their spinal and grip load, so a rule check reads them", async () => {
    const squat = EXERCISES.find((e) => e.spinalLoad === 'high')!;
    const easy = EXERCISES.find((e) => e.spinalLoad !== 'high' && e.gripLoad !== 'high')!;
    await db.session.put({ id: 'today', blockId: 'block_1', daySlot: 'A', daySlotName: 'Lower Body Heavy', date: todayIso() });
    await db.session.put({ id: 'old', blockId: 'block_1', daySlot: 'A', daySlotName: 'Lower', date: shiftIso(todayIso(), -6) });
    await db.setLog.bulkPut([
      { sessionId: 'today', exerciseId: squat.id, setNo: 1, weightKg: 100, reps: 5 },
      { sessionId: 'today', exerciseId: squat.id, setNo: 2, weightKg: 100, reps: 5 },
      { sessionId: 'today', exerciseId: easy.id, setNo: 1, weightKg: 20, reps: 10 },
      { sessionId: 'old', exerciseId: squat.id, setNo: 1, weightKg: 100, reps: 5 },
    ]);
    const context = await buildCoachContext(EXERCISES);
    const rows = context.payload.recentSessions as { date: string; exercises?: string[] }[];
    const today = rows.find((r) => r.date === todayIso())!;
    expect(today.exercises).toContain(`${squat.name} (high spinal load${squat.gripLoad === 'high' ? ', high grip load' : ''}) ×2`);
    expect(today.exercises).toContain(`${easy.name} ×1`);
    // older sessions stay headlines
    expect(rows.find((r) => r.date === shiftIso(todayIso(), -6))!.exercises).toBeUndefined();

    const system = (await ask([says('ok')])).sent[0]?.system[0]?.text ?? '';
    expect(system).toMatch(/A rule you did not check is not respected or broken; it is unknown/);
    expect(system).toMatch(/when soreness usually peaks/);
  });

  it('reads the golf habit as a habit: a round is only on a day a round is booked', async () => {
    /* It told the lifter "golf is tomorrow morning" on a Friday, from the
       Saturday habit in Settings, with no round booked (2026-12-04). */
    const tomorrow = shiftIso(todayIso(), 1);
    await writeTraining({ ...(await readTraining()), golfWeekdays: [weekdayOf(tomorrow)] });
    let context = await buildCoachContext(EXERCISES);
    const lifter = context.payload.lifter as Record<string, unknown>;
    expect(lifter.golfDays).toBeUndefined();
    expect(lifter.golfUsuallyOn).toHaveLength(1);
    expect(context.payload.nextGolfRound).toBe('none booked in the next fortnight');

    await db.golfDay.put({ date: tomorrow, status: 'planned', holes: 18 });
    context = await buildCoachContext(EXERCISES);
    expect(context.payload.nextGolfRound).toMatch(/\(tomorrow\)$/);
    const system = (await ask([says('ok')])).sent[0]?.system[0]?.text ?? '';
    expect(system).toMatch(/describe habits, never bookings/);
  });

  it('sees the life outside the gym, but never double-counts the gym', async () => {
    /* The nutrition app logs gardening and walks into the shared activity
       table; gym sessions also write an estimated row there. The first is
       recovery load the coach must see; the second is already in
       recentSessions and would be counted twice. */
    await db.sharedActivity.put({
      date: shiftIso(todayIso(), -1),
      name: 'Gardening',
      kcal: 540,
      source: 'manual',
    });
    await db.sharedActivity.put({
      date: shiftIso(todayIso(), -2),
      name: 'Workout A (est.)',
      kcal: 300,
      source: 'workout',
    });
    await db.sharedActivity.put({
      date: shiftIso(todayIso(), -40),
      name: 'Old walk',
      kcal: 200,
      source: 'manual',
    });
    const context = await buildCoachContext(EXERCISES);
    const rows = context.payload.otherActivity as { name: string; weekday: string }[];
    expect(rows.map((row) => row.name)).toEqual(['Gardening']);
    expect(rows[0]?.weekday).toMatch(/^(Mon|Tue|Wed|Thu|Fri|Sat|Sun)$/);
  });

  it('sums the month into a weekly trajectory, this week first', async () => {
    const context = await buildCoachContext(EXERCISES);
    const weeks = context.payload.weeklySetTotals as { weekStarting: string }[];
    expect(weeks).toHaveLength(5);
    expect(weeks[0]?.weekStarting).toBe(weekStart(todayIso()));
    expect(weeks[1]?.weekStarting).toBe(shiftIso(weekStart(todayIso()), -7));
  });
});

describe('binning dates into weeks, so the model never has to', () => {
  /* "Two golf rounds with gardening last week" came out of a nine-day
     stretch: the rows carried dates and weekdays but nothing said which week
     each belonged to, and the model did its own calendar maths. Same failure
     as deriving weekdays from dates, one size up. */
  it('labels dates relative to the week of the given today', () => {
    const today = '2026-09-29'; // a Tuesday; its week starts Mon 09-28
    expect(weekLabelOf('2026-09-29', today)).toBe('this week');
    expect(weekLabelOf('2026-09-28', today)).toBe('this week');
    expect(weekLabelOf('2026-09-27', today)).toBe('last week'); // Sunday before
    expect(weekLabelOf('2026-09-21', today)).toBe('last week'); // its Monday
    expect(weekLabelOf('2026-09-20', today)).toBe('2 weeks ago');
    expect(weekLabelOf('2026-09-19', today)).toBe('2 weeks ago'); // the golf+gardening weekend
    expect(weekLabelOf('2026-10-05', today)).toBe('next week');
    expect(weekLabelOf('2026-10-12', today)).toBe('in 2 weeks');
  });
});

describe('what the coach knows about body weight', () => {
  it('sees the log as weekly averages and the four-week move, not one weigh-in', async () => {
    const monday = weekStart(todayIso());
    const rows = [];
    for (let back = 0; back < 6; back += 1) {
      const kg = 81.5 + back * 0.5; // heavier further back: a steady loss
      rows.push({ date: shiftIso(monday, -7 * back), kg });
      rows.push({ date: shiftIso(monday, -7 * back + 1), kg: kg + 0.2 });
    }
    await db.sharedBodyWeight.bulkPut(rows);

    const context = await buildCoachContext(EXERCISES);
    const weight = context.payload.bodyWeight as {
      latestKg: number;
      weeks: { week: string; avgKg: number; entries: number }[];
      changeKg4w: number;
    };
    expect(weight.latestKg).toBe(81.7);
    expect(weight.weeks[0]).toEqual({ week: 'this week', avgKg: 81.6, entries: 2 });
    expect(weight.weeks[1]?.week).toBe('last week');
    expect(weight.weeks).toHaveLength(6);
    expect(weight.changeKg4w).toBe(-2);
    const { sent } = await ask([says('ok')]);
    expect(sent[0]?.system[0]?.text ?? '').toMatch(/bodyWeight\.weeks is their weigh-ins as a weekly average/);
  });
});
