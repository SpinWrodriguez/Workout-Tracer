import { atCeiling, microplateHint, nextRung, prevRung, snapToLadder } from './loadable';

/* -------------------------------------------------------------------------- */
/*  Progression suggestion — spec Phase 2.                                    */
/*                                                                            */
/*    hit top of rep range at RIR ≥ 2  → next rung up                         */
/*    hit rep range at RIR 0–1         → repeat the same weight               */
/*    missed the rep range twice       → hold, flag for review                */
/*                                                                            */
/*  And the bridge, for a ladder with gaps. Adjustable dumbbells go 15 then    */
/*  18: a 20% jump that turns 12 shoulder-press reps into 6. Above            */
/*  BRIDGE_JUMP the step starts as one set at the new weight and the rest at   */
/*  the old one; a missed step up, of any size, does the same instead of      */
/*  repeating a weight that was just failed.                                  */
/*                                                                            */
/*  The suggestion always lands on a real rung, so it can never prescribe a    */
/*  weight the rack cannot make.                                              */
/* -------------------------------------------------------------------------- */

/**
 * Fallback rep range when the block carries no target for an exercise. Phase 3
 * writes real BlockExercise targets; until then 8–10 is the working default,
 * which is what makes a completed 3×10 read as top of range.
 */
export const DEFAULT_REP_RANGE = { low: 8, high: 10 } as const;

/** Enough of a SetLog to judge a top set, in the order they were performed. */
export interface HistorySet {
  sessionId: string;
  date: string;
  weightKg?: number;
  reps: number;
  rir?: number;
  rpe?: number;
}

export type ProgressionOutcome =
  | 'start' // nothing logged yet
  | 'increase'
  | 'repeat'
  | 'hold_review' // missed the range twice
  | 'ceiling' // nothing heavier is loadable
  | 'capped'; // heavier is loadable, but not with good form — the lifter's cap

export interface Progression {
  outcome: ProgressionOutcome;
  /** The weight to put on the bar next, snapped to a rung. */
  suggestedKg?: number;
  /** The top set this was derived from. */
  lastKg?: number;
  lastReps?: number;
  lastRir?: number;
  reason: string;
  /** Set when the step up is large enough to want microplates. */
  microplateNote?: string;
  /**
   * Bridging a big jump: the first set at `suggestedKg`, every set after it
   * at this lighter weight.
   */
  backOffKg?: number;
}

/**
 * A step up bigger than this (as a fraction of the load) is bridged with one
 * set at the new weight. 15 to 18 kg is 20%; a barbell's 2.5 kg at 20 kg is
 * 12.5% and steps up whole, as before.
 */
export const BRIDGE_JUMP = 0.15;

/** Heaviest set; ties broken by reps. Bodyweight sets fall back to reps. */
export function topSet(sets: HistorySet[]): HistorySet | undefined {
  return sets.reduce<HistorySet | undefined>((best, set) => {
    if (!best) return set;
    const a = set.weightKg ?? 0;
    const b = best.weightKg ?? 0;
    if (a > b) return set;
    if (a === b && set.reps > best.reps) return set;
    return best;
  }, undefined);
}

/** Groups history into sessions, most recent first. */
export function sessionsFromHistory(sets: HistorySet[]): HistorySet[][] {
  const bySession = new Map<string, HistorySet[]>();
  for (const set of sets) {
    const list = bySession.get(set.sessionId) ?? [];
    list.push(set);
    bySession.set(set.sessionId, list);
  }
  return [...bySession.values()]
    .sort((a, b) => (b[0]?.date ?? '').localeCompare(a[0]?.date ?? ''))
    .map((list) => list);
}

export interface ProgressionInput {
  ladder: number[];
  history: HistorySet[];
  repRangeLow?: number;
  repRangeHigh?: number;
  /**
   * True for a hold measured in seconds. The maths is identical — a number in
   * a range is a number in a range — but the prose is not: "Hit 45 reps — add
   * a rep" on a plank is advice about a quantity the exercise does not have.
   */
  timed?: boolean;
  /**
   * True when the ladder is rated bands. Same maths again, different prose:
   * the next rung is a different band, not more plates, and a 55% jump between
   * bands is normal — suggesting microplates for it would be nonsense.
   */
  band?: boolean;
  /**
   * False for a cable stack or dial dumbbells, where nothing can be added
   * between the rungs: a microplate note there is advice about a bar the
   * exercise does not use.
   */
  plates?: boolean;
  /** Counted one side at a time, so the advice says "reps each side". */
  perSide?: boolean;
  /**
   * The heaviest the lifter can use with good form (settings' exerciseCaps).
   * Rungs above it are dropped before anything else runs, so no branch — the
   * step up, the bridge, a snap back from an over-cap set — can suggest one.
   */
  capKg?: number;
}

export function suggestProgression({
  ladder: fullLadder,
  history,
  repRangeLow = DEFAULT_REP_RANGE.low,
  repRangeHigh = DEFAULT_REP_RANGE.high,
  timed = false,
  band = false,
  plates = true,
  perSide = false,
  capKg,
}: ProgressionInput): Progression {
  const under =
    capKg === undefined ? fullLadder : fullLadder.filter((rung) => rung <= capKg + 1e-9);
  // A cap under the lightest rung still leaves the lightest rung to use.
  const ladder = under.length > 0 ? under : fullLadder.slice(0, 1);
  /* Capped by the lifter rather than by the rack: the rack could go on. */
  const formCapped = ladder.length < fullLadder.length;
  /** How a load reads back: "17 kg" on a bar, "the 17 kg band" in a drawer. */
  const named = (value: number | undefined) =>
    band ? `the ${value} kg band` : `${value} kg`;
  const sessions = sessionsFromHistory(history);
  const latest = sessions[0] ? topSet(sessions[0]) : undefined;

  if (!latest) {
    return {
      outcome: 'start',
      suggestedKg: ladder[0],
      reason: band
        ? 'No history yet — start on a band you can hold for the whole range, and log its kg.'
        : 'No history yet — pick a weight you can hold for the whole range.',
    };
  }

  const base = { lastKg: latest.weightKg, lastReps: latest.reps, lastRir: latest.rir };
  const loaded = latest.weightKg;
  const unit = `${timed ? 'seconds' : 'reps'}${perSide ? ' each side' : ''}`;

  // Unloaded work (pull-ups, planks) has no rung to move to; the rep range is
  // the progression. A band set logged without its kg lands here too, and the
  // advice is to start logging it — that is what unlocks the ladder.
  if (loaded === undefined || ladder.length === 0) {
    const hitTop = latest.reps >= repRangeHigh;
    return {
      ...base,
      outcome: hitTop ? 'increase' : 'repeat',
      reason: hitTop
        ? band && ladder.length > 0
          ? `Hit ${latest.reps} reps — step up to the next band, and log its kg.`
          : timed
            ? `Held ${latest.reps} seconds — add time or slow the breathing, there is no load to add.`
            : `Hit ${latest.reps} reps — add a rep or slow the tempo, there is no load to add.`
        : `Work up to ${repRangeHigh} ${unit} at this difficulty.`,
    };
  }

  const missedRange = latest.reps < repRangeLow;

  /*
   * Building into a heavier weight: this session had sets below its top
   * weight, or the session before was lighter. Either way the weight below is
   * where the other sets belong until the top set reaches the range.
   */
  const below = prevRung(loaded, ladder);
  const previousTop = sessions[1] ? topSet(sessions[1]) : undefined;
  const bridging = sessions[0]?.some((set) => (set.weightKg ?? loaded) < loaded - 1e-9) ?? false;
  const steppedUp =
    previousTop?.weightKg !== undefined && previousTop.weightKg < loaded - 1e-9;

  /* A set logged above the cap snaps down to the cap, which is also the rung
     below it — "one set at 45, the rest at 45" is not a bridge. */
  const overCap = formCapped && loaded > (ladder.at(-1) as number) + 1e-9;

  if (missedRange && !band && below !== undefined && !overCap && (bridging || steppedUp)) {
    return {
      ...base,
      outcome: 'repeat',
      suggestedKg: snapToLadder(loaded, ladder),
      backOffKg: below,
      reason: `${latest.reps} ${unit} at ${named(loaded)} — one set there, the rest at ${named(below)}. Add a ${
        timed ? 'second' : 'rep'
      } to the first set each time; at ${repRangeLow}, move every set up.`,
    };
  }

  if (missedRange) {
    const previous = sessions[1] ? topSet(sessions[1]) : undefined;
    const missedTwice =
      previous !== undefined &&
      previous.reps < repRangeLow &&
      Math.abs((previous.weightKg ?? 0) - loaded) < 1e-9;

    if (missedTwice) {
      const back = snapToLadder(loaded, ladder);
      return {
        ...base,
        outcome: 'hold_review',
        suggestedKg: back,
        reason: `Missed ${repRangeLow} ${unit} twice — hold here and review the exercise.`,
      };
    }
    return {
      ...base,
      outcome: 'repeat',
      suggestedKg: snapToLadder(loaded, ladder),
      reason: `Short of ${repRangeLow} ${unit} — same weight again.`,
    };
  }

  const hitTop = latest.reps >= repRangeHigh;
  const rir = latest.rir ?? (latest.rpe !== undefined ? 10 - latest.rpe : undefined);
  const fresh = rir === undefined || rir >= 2;
  /* What they did, said as they did it: "Hit 12 reps, above the 5-6 range"
     on a chop done for endurance, not "Hit 6 reps", which is the range top
     and not what happened. */
  const hit =
    latest.reps > repRangeHigh
      ? `Hit ${latest.reps} ${unit}, above the ${repRangeLow}-${repRangeHigh} range`
      : `Hit ${latest.reps} ${unit}`;

  if (hitTop && fresh) {
    if (atCeiling(loaded, ladder) && formCapped) {
      const top = ladder.at(-1) as number;
      return {
        ...base,
        outcome: 'capped',
        suggestedKg: top,
        reason: `${hit}${rir === undefined ? '' : ` at RIR ${rir}`}. ${named(top)} is your max with good form, so the load stays — make the ${
          timed ? 'hold' : 'reps'
        } harder instead: slower on the way back, a pause at the end, cleaner position.`,
      };
    }
    if (atCeiling(loaded, ladder)) {
      return {
        ...base,
        outcome: 'ceiling',
        suggestedKg: snapToLadder(loaded, ladder),
        reason: band
          ? `${loaded} kg is the strongest band you own — add reps, slow the tempo, or double up.`
          : `${loaded} kg is the heaviest loadable weight — add reps or change the exercise.`,
      };
    }
    const up = nextRung(loaded, ladder);
    if (!band && up !== undefined && (up - loaded) / loaded > BRIDGE_JUMP) {
      const pct = Math.round(((up - loaded) / loaded) * 100);
      return {
        ...base,
        outcome: 'increase',
        suggestedKg: up,
        backOffKg: loaded,
        reason: `${hit}${rir === undefined ? '' : ` at RIR ${rir}`}, and the next step is a ${pct}% jump — one set at the new weight, the rest at the old.`,
      };
    }
    return {
      ...base,
      outcome: 'increase',
      suggestedKg: up,
      reason:
        rir === undefined
          ? `${hit}. No RIR logged, so this assumes it was not a grinder.`
          : `${hit} at RIR ${rir}.`,
      // Between bands a 50% jump is the product, not a gap microplates can fill.
      microplateNote: band || !plates ? undefined : microplateHint(loaded, ladder),
    };
  }

  return {
    ...base,
    outcome: 'repeat',
    suggestedKg: snapToLadder(loaded, ladder),
    reason: hitTop
      ? `${hit} but at RIR ${rir} — same weight until it is not a grinder.`
      : `In range at ${latest.reps} ${unit} — same weight, work toward ${repRangeHigh}.`,
  };
}

export const OUTCOME_LABEL: Record<ProgressionOutcome, string> = {
  start: 'first time',
  increase: 'go up',
  repeat: 'repeat',
  hold_review: 'review',
  ceiling: 'ceiling',
  capped: 'at max',
};
