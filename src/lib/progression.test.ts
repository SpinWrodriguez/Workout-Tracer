import { describe, expect, it } from 'vitest';
import { EXERCISES } from '../db/seed/exercises';
import { DEFAULT_INVENTORY, ladderFor } from './loadable';
import { suggestProgression, topSet, type HistorySet } from './progression';

const find = (id: string) => {
  const exercise = EXERCISES.find((e) => e.id === id);
  if (!exercise) throw new Error(`missing seed exercise ${id}`);
  return exercise;
};

const GOBLET = ladderFor(find('kb_goblet_squat'), DEFAULT_INVENTORY);
const FREE_BAR = ladderFor(find('bb_back_squat'), DEFAULT_INVENTORY);

function session(id: string, date: string, sets: Partial<HistorySet>[]): HistorySet[] {
  return sets.map((set, i) => ({
    sessionId: id,
    date,
    setNo: i + 1,
    reps: 10,
    ...set,
  })) as HistorySet[];
}

describe('Phase 2 acceptance — progression suggestion', () => {
  /*
   * These two used to expect 20 kg -> 23 kg with a microplate note, on a
   * hand-held ladder built from the symmetric pair maths. That ladder was
   * wrong: the plates in this garage have grips, so a hand holds one plate and
   * the rungs are 1.25, 5, 10, 20. The interesting cases changed with it.
   */
  it('says a 40 kg goblet squat has nowhere heavier to go', () => {
    const history = session('s1', '2026-08-30', [
      { weightKg: 40, reps: 10, rir: 3 },
      { weightKg: 40, reps: 10, rir: 3 },
      { weightKg: 40, reps: 10, rir: 3 },
    ]);
    const result = suggestProgression({ ladder: GOBLET, history, repRangeLow: 8, repRangeHigh: 10 });
    /* Three sets of ten with three reps left is exactly when the app should
       add load — and it cannot: the ceiling used to be the 20 kg plate, and
       is now the dumbbells' top dial stop. Saying so is the useful answer;
       inventing a heavier number was not. */
    expect(result.outcome).toBe('ceiling');
    expect(result.suggestedKg).toBe(40);
    expect(result.reason).toMatch(/heaviest loadable weight/);
  });

  it('steps a 20 kg goblet to the next dial stop instead of stalling', () => {
    const history = session('s1', '2026-08-30', [
      { weightKg: 20, reps: 10, rir: 3 },
      { weightKg: 20, reps: 10, rir: 3 },
      { weightKg: 20, reps: 10, rir: 3 },
    ]);
    const result = suggestProgression({ ladder: GOBLET, history, repRangeLow: 8, repRangeHigh: 10 });
    /* This used to be the ceiling case: 20 was the heaviest gripped plate.
       The adjustable dumbbells continue the ladder, so 20 now steps to 22. */
    expect(result.outcome).toBe('increase');
    expect(result.suggestedKg).toBe(22);
  });

  it('no longer calls 10 kg a doubling away from the next rung', () => {
    const history = session('s1', '2026-08-30', [{ weightKg: 10, reps: 10, rir: 3 }]);
    const result = suggestProgression({ ladder: GOBLET, history, repRangeLow: 8, repRangeHigh: 10 });
    /* 10 to 20 with nothing between earned a 100% warning. The dial stops
       fill the gap: 10 steps to 11, an ordinary jump needing no note. */
    expect(result.suggestedKg).toBe(11);
    expect(result.microplateNote).toBeUndefined();
  });

  it('still moves a barbell lift one real rung, not to a made-up number', () => {
    const history = session('s1', '2026-08-30', [
      { weightKg: 20, reps: 10, rir: 3 },
      { weightKg: 20, reps: 10, rir: 3 },
      { weightKg: 20, reps: 10, rir: 3 },
    ]);
    const result = suggestProgression({ ladder: FREE_BAR, history, repRangeLow: 8, repRangeHigh: 10 });
    // Bar plus a pair of 1.25s. Not 22, not 23: those cannot be built.
    expect(result.outcome).toBe('increase');
    expect(result.suggestedKg).toBe(22.5);
  });
});

describe('progression along the band drawer', () => {
  const BANDS = ladderFor(find('bd_lateral_walk'), DEFAULT_INVENTORY);

  it('sends a finished band to the next band up, never to microplates', () => {
    const history = session('s1', '2026-09-14', [{ weightKg: 11, reps: 20, rir: 3 }]);
    const result = suggestProgression({
      ladder: BANDS,
      history,
      repRangeLow: 12,
      repRangeHigh: 20,
      band: true,
    });
    expect(result.outcome).toBe('increase');
    expect(result.suggestedKg).toBe(17);
    // The screen names the band from suggestedKg; the reason is the why.
    expect(result.reason).toBe('Hit 20 reps at RIR 3.');
    /* 11 → 17 is a 55% jump, which on a bar would demand microplates. Between
       bands it is just the next band; the note would be nonsense. */
    expect(result.microplateNote).toBeUndefined();
  });

  it('names the strongest band as the ceiling, with doubling as the out', () => {
    const history = session('s1', '2026-09-14', [{ weightKg: 21, reps: 20, rir: 3 }]);
    const result = suggestProgression({
      ladder: BANDS,
      history,
      repRangeLow: 12,
      repRangeHigh: 20,
      band: true,
    });
    expect(result.outcome).toBe('ceiling');
    expect(result.reason).toMatch(/strongest band/);
  });

  it('nudges an old kg-less band set toward logging the rating', () => {
    /* Every band set logged before this change carries reps only. The maths
       cannot rung without a number, so the advice is what unlocks it. */
    const history = session('s1', '2026-09-14', [{ weightKg: undefined, reps: 20, rir: 2 }]);
    const result = suggestProgression({
      ladder: BANDS,
      history,
      repRangeLow: 12,
      repRangeHigh: 20,
      band: true,
    });
    expect(result.outcome).toBe('increase');
    expect(result.reason).toMatch(/next band, and log its kg/);
  });
});

describe('progression rules (spec Phase 2)', () => {
  it('repeats the weight when the top of the range came at RIR 0–1', () => {
    const history = session('s1', '2026-08-30', [{ weightKg: 50, reps: 10, rir: 1 }]);
    const result = suggestProgression({ ladder: FREE_BAR, history, repRangeLow: 8, repRangeHigh: 10 });
    expect(result.outcome).toBe('repeat');
    expect(result.suggestedKg).toBe(50);
    expect(result.reason).toMatch(/grinder/);
  });

  it('repeats when the set landed mid-range', () => {
    const history = session('s1', '2026-08-30', [{ weightKg: 50, reps: 9, rir: 3 }]);
    const result = suggestProgression({ ladder: FREE_BAR, history, repRangeLow: 8, repRangeHigh: 10 });
    expect(result.outcome).toBe('repeat');
    expect(result.suggestedKg).toBe(50);
  });

  it('repeats after a single miss, then holds for review after the second', () => {
    const first = session('s1', '2026-08-24', [{ weightKg: 50, reps: 6, rir: 0 }]);
    const once = suggestProgression({
      ladder: FREE_BAR,
      history: first,
      repRangeLow: 8,
      repRangeHigh: 10,
    });
    expect(once.outcome).toBe('repeat');

    const twice = suggestProgression({
      ladder: FREE_BAR,
      history: [...first, ...session('s2', '2026-08-31', [{ weightKg: 50, reps: 7, rir: 0 }])],
      repRangeLow: 8,
      repRangeHigh: 10,
    });
    expect(twice.outcome).toBe('hold_review');
    expect(twice.suggestedKg).toBe(50);
    expect(twice.reason).toMatch(/twice/);
  });

  it('does not call it two misses when the weight changed in between', () => {
    const history = [
      ...session('s1', '2026-08-24', [{ weightKg: 46, reps: 6 }]),
      ...session('s2', '2026-08-31', [{ weightKg: 50, reps: 6 }]),
    ];
    const result = suggestProgression({ ladder: FREE_BAR, history, repRangeLow: 8, repRangeHigh: 10 });
    expect(result.outcome).toBe('repeat');
  });

  it('stops at the ceiling instead of suggesting an unloadable weight', () => {
    const history = session('s1', '2026-08-30', [{ weightKg: 95, reps: 10, rir: 3 }]);
    const result = suggestProgression({ ladder: FREE_BAR, history, repRangeLow: 8, repRangeHigh: 10 });
    expect(result.outcome).toBe('ceiling');
    expect(result.suggestedKg).toBe(95);
  });

  it('always lands on a rung, never between them', () => {
    for (const reps of [6, 8, 9, 10, 12]) {
      for (const rir of [0, 1, 2, 3]) {
        const history = session('s1', '2026-08-30', [{ weightKg: 50, reps, rir }]);
        const { suggestedKg } = suggestProgression({
          ladder: FREE_BAR,
          history,
          repRangeLow: 8,
          repRangeHigh: 10,
        });
        expect(FREE_BAR).toContain(suggestedKg);
      }
    }
  });

  it('falls back to RPE when RIR was not logged', () => {
    const history = session('s1', '2026-08-30', [{ weightKg: 50, reps: 10, rpe: 7 }]);
    const result = suggestProgression({ ladder: FREE_BAR, history, repRangeLow: 8, repRangeHigh: 10 });
    expect(result.outcome).toBe('increase');
    expect(result.suggestedKg).toBe(52.5);
  });

  it('progresses reps, not load, for bodyweight work', () => {
    const ladder = ladderFor(find('bw_pull_up'), DEFAULT_INVENTORY);
    const history = session('s1', '2026-08-30', [{ reps: 10, rir: 2, weightKg: undefined }]);
    const result = suggestProgression({ ladder, history, repRangeLow: 6, repRangeHigh: 10 });
    expect(result.outcome).toBe('increase');
    expect(result.suggestedKg).toBeUndefined();
    expect(result.reason).toMatch(/no load to add/);
  });

  it('starts at the lightest rung with no history', () => {
    const result = suggestProgression({ ladder: FREE_BAR, history: [] });
    expect(result.outcome).toBe('start');
    expect(result.suggestedKg).toBe(20);
  });

  it('reads the top set as the heaviest, breaking ties on reps', () => {
    const sets = session('s1', '2026-08-30', [
      { weightKg: 40, reps: 12 },
      { weightKg: 50, reps: 8 },
      { weightKg: 50, reps: 10 },
    ]);
    expect(topSet(sets)).toMatchObject({ weightKg: 50, reps: 10 });
  });
});

describe('advice in the exercise\'s own units', () => {
  /* The maths is unit-blind; the prose was not. "Hit 45 reps — add a rep" on
     a plank is advice about a quantity the exercise does not have. */
  const hold = (reps: number): HistorySet[] => [
    { sessionId: 's1', date: '2026-09-01', reps },
  ];

  it('talks about time on a timed hold at the top of its range', () => {
    const got = suggestProgression({
      ladder: [],
      history: hold(60),
      repRangeLow: 30,
      repRangeHigh: 60,
      timed: true,
    });
    expect(got.outcome).toBe('increase');
    expect(got.reason).toContain('Held 60 seconds');
    expect(got.reason).toContain('add time');
    expect(got.reason).not.toContain('rep');
  });

  it('talks about seconds under the range too', () => {
    const got = suggestProgression({
      ladder: [],
      history: hold(40),
      repRangeLow: 30,
      repRangeHigh: 60,
      timed: true,
    });
    expect(got.reason).toBe('Work up to 60 seconds at this difficulty.');
  });

  it('keeps saying reps for everything else, exactly as before', () => {
    const got = suggestProgression({ ladder: [], history: hold(10) });
    expect(got.reason).toContain('Hit 10 reps — add a rep');
  });
});

describe('bridging a big dumbbell jump', () => {
  /* The adjustable dumbbells go 15 then 18: a 20% jump on a shoulder press
     turned 12 clean reps into 6, and the app then said to repeat 18 kg on
     every set. The bridge is one set at the new weight, the rest at the old. */
  const DUMBBELLS = ladderFor(find('db_shoulder_press'), DEFAULT_INVENTORY);

  it('starts a jump over 15% as one set at the new weight', () => {
    const history = session('s1', '2026-10-29', [
      { weightKg: 15, reps: 12, rir: 2 },
      { weightKg: 15, reps: 12, rir: 2 },
      { weightKg: 15, reps: 12, rir: 2 },
    ]);
    const result = suggestProgression({ ladder: DUMBBELLS, history, repRangeLow: 8, repRangeHigh: 12 });
    expect(result.outcome).toBe('increase');
    expect(result.suggestedKg).toBe(18);
    expect(result.backOffKg).toBe(15);
    expect(result.reason).toMatch(/20% jump/);
    // The bridge is the answer to the gap; microplates on a dial dumbbell are not.
    expect(result.microplateNote).toBeUndefined();
  });

  it('keeps bridging, not repeating the failed weight, after a missed step up', () => {
    const history = [
      ...session('s1', '2026-10-29', [{ weightKg: 15, reps: 12, rir: 2 }]),
      ...session('s2', '2026-11-05', [
        { weightKg: 18, reps: 6, rir: 0 },
        { weightKg: 18, reps: 6, rir: 0 },
        { weightKg: 18, reps: 6, rir: 0 },
      ]),
    ];
    const result = suggestProgression({ ladder: DUMBBELLS, history, repRangeLow: 8, repRangeHigh: 12 });
    expect(result.outcome).toBe('repeat');
    expect(result.suggestedKg).toBe(18);
    expect(result.backOffKg).toBe(15);
  });

  it('carries on bridging from a session that was already split', () => {
    const history = session('s2', '2026-11-05', [
      { weightKg: 18, reps: 7, rir: 1 },
      { weightKg: 15, reps: 11, rir: 2 },
      { weightKg: 15, reps: 10, rir: 2 },
    ]);
    const result = suggestProgression({ ladder: DUMBBELLS, history, repRangeLow: 8, repRangeHigh: 12 });
    expect(result.backOffKg).toBe(15);
    expect(result.outcome).not.toBe('hold_review');
  });

  it('moves every set up once the top set reaches the range', () => {
    const history = session('s3', '2026-11-12', [
      { weightKg: 18, reps: 8, rir: 1 },
      { weightKg: 15, reps: 12, rir: 2 },
    ]);
    const result = suggestProgression({ ladder: DUMBBELLS, history, repRangeLow: 8, repRangeHigh: 12 });
    expect(result.outcome).toBe('repeat');
    expect(result.suggestedKg).toBe(18);
    expect(result.backOffKg).toBeUndefined();
  });

  it('leaves a small barbell step whole', () => {
    const history = session('s1', '2026-08-30', [{ weightKg: 50, reps: 10, rir: 3 }]);
    const result = suggestProgression({ ladder: FREE_BAR, history, repRangeLow: 8, repRangeHigh: 10 });
    expect(result.backOffKg).toBeUndefined();
  });
});

describe('what the advice says they did', () => {
  it('names the reps done, not the range top, and says when they were over it', () => {
    // A chop for 5-6 fast reps, done for 12: the old line said "Hit 6 reps".
    const history = session('s1', '2026-11-09', [{ weightKg: 40, reps: 12, rir: 2 }]);
    const result = suggestProgression({ ladder: [35, 40, 45, 50], history, repRangeLow: 5, repRangeHigh: 6 });
    expect(result.outcome).toBe('increase');
    // The weight is in suggestedKg and said once by the screen; the reason is the why.
    expect(result.suggestedKg).toBe(45);
    expect(result.reason).toBe('Hit 12 reps, above the 5-6 range at RIR 2.');
  });

  it('keeps microplates for bars only', () => {
    const history = session('s1', '2026-11-09', [{ weightKg: 40, reps: 12, rir: 2 }]);
    const stack = suggestProgression({ ladder: [35, 40, 45, 50], history, repRangeLow: 5, repRangeHigh: 6, plates: false });
    expect(stack.microplateNote).toBeUndefined();
    const bar = suggestProgression({ ladder: [35, 40, 45, 50], history, repRangeLow: 5, repRangeHigh: 6 });
    expect(bar.microplateNote).toMatch(/microplates/);
  });
});

describe('advice for a per-side exercise', () => {
  it('counts the reps each side', () => {
    // A scoop toss for 5-7 each side, logged as 10 a side.
    const history = session('s1', '2026-11-16', [{ weightKg: 40, reps: 10, rir: 1 }]);
    const result = suggestProgression({ ladder: [35, 40, 45], history, repRangeLow: 5, repRangeHigh: 7, perSide: true });
    expect(result.reason).toMatch(/^Hit 10 reps each side, above the 5-7 range but at RIR 1/);
  });
});

describe('a weight the lifter has capped for form', () => {
  const CHOP = ladderFor(find('cb_chop'), DEFAULT_INVENTORY);
  // The screenshot that asked for this: 45 kg × 6, 6, 6 each side at RIR 2.
  const clean45 = session('s1', '2026-11-26', [
    { weightKg: 45, reps: 6, rir: 2 },
    { weightKg: 45, reps: 6, rir: 2 },
    { weightKg: 45, reps: 6, rir: 2 },
  ]);
  const chop = { history: clean45, repRangeLow: 5, repRangeHigh: 6, perSide: true, plates: false };

  it('goes up without a cap, which is the advice being vetoed', () => {
    const result = suggestProgression({ ladder: CHOP, ...chop });
    expect(result.outcome).toBe('increase');
    expect(result.suggestedKg).toBeGreaterThan(45);
  });

  it('holds at the cap and progresses the set instead', () => {
    const result = suggestProgression({ ladder: CHOP, ...chop, capKg: 45 });
    expect(result.outcome).toBe('capped');
    expect(result.suggestedKg).toBe(45);
    expect(result.reason).toMatch(/^Hit 6 reps each side at RIR 2\. 45 kg is your max with good form/);
    expect(result.reason).not.toMatch(/heaviest loadable/);
  });

  it('snaps a set logged over the cap back down to it', () => {
    const history = session('s1', '2026-11-26', [{ weightKg: 50, reps: 5, rir: 1 }]);
    const result = suggestProgression({ ladder: CHOP, ...chop, history, capKg: 45 });
    expect(result.outcome).toBe('repeat');
    expect(result.suggestedKg).toBe(45);
  });

  it('does not bridge from an over-cap set to the cap itself', () => {
    const history = [
      ...session('s0', '2026-11-19', [{ weightKg: 45, reps: 6, rir: 2 }]),
      ...session('s1', '2026-11-26', [
        { weightKg: 50, reps: 3, rir: 0 },
        { weightKg: 45, reps: 6, rir: 2 },
      ]),
    ];
    const result = suggestProgression({ ladder: CHOP, ...chop, history, capKg: 45 });
    expect(result.backOffKg).toBeUndefined();
    expect(result.suggestedKg).toBe(45);
  });

  it('still steps up to the cap from below it', () => {
    const history = session('s1', '2026-11-26', [{ weightKg: 40, reps: 6, rir: 2 }]);
    const result = suggestProgression({ ladder: CHOP, ...chop, history, capKg: 45 });
    expect(result.outcome).toBe('increase');
    expect(result.suggestedKg).toBe(45);
  });

  it('keeps the rack\'s own ceiling wording when the cap is above the rack', () => {
    const top = CHOP.at(-1) as number;
    const history = session('s1', '2026-11-26', [{ weightKg: top, reps: 6, rir: 2 }]);
    const result = suggestProgression({ ladder: CHOP, ...chop, history, capKg: top + 50 });
    expect(result.outcome).toBe('ceiling');
  });
});
