/* -------------------------------------------------------------------------- */
/*  The coach: a question about your own training, answered from your data.    */
/*                                                                            */
/*  What it is sent, every time, is small and fixed: the training settings,    */
/*  this week's workouts, the last few sessions, and the muscles that are      */
/*  short. About six hundred tokens. Everything else it has to ask for, and    */
/*  the asking is answered on the device by coachTools.ts.                    */
/*                                                                            */
/*  Two rules make it trustworthy rather than plausible:                       */
/*   1. Numbers come from the context or a tool result. The prompt says so,    */
/*      and the context is computed by the same functions the screens use, so  */
/*      a figure it repeats is a figure the app itself would show.            */
/*   2. It cannot change anything. Every tool is read-only.                    */
/*                                                                            */
/*  It is not a generator. Building a workout is a constrained selection with  */
/*  a validator behind it, and that lives in aiWorkout.ts — a chat that        */
/*  quietly wrote workouts would bypass every rule that file enforces.        */
/* -------------------------------------------------------------------------- */

import { db } from '../db/db';
import { MUSCLE_BY_ID } from '../db/seed/muscles';
import type { Exercise, MuscleId, SetLog } from '../db/types';
import { readAiInstructions, readCoachMemory, readExerciseCaps, readTraining } from '../db/settings';
import { streamConversation, type AskUsage } from './askModel';
import { COACH_TOOLS, runCoachTool } from './coachTools';
import { daysBetween, shiftIso, todayIso, weekStart } from './format';
import { WEEKDAY_LABEL, weekdayOf } from './golf';
import { fairShare, setsPerMuscle } from './volume';
import { readWeekPlan, type WeekPlan } from './weekPlan';
import { nextAfter, queueFrom, rotationEnd } from './rotation';
import type { DaySlot } from '../db/types';
import { dayLabel } from './dayLabel';
import { foodContext, foodWeights, readFoodDoc, whenLabel } from './coachFood';

/**
 * How many times it may stop to look something up before answering.
 *
 * Each round is a whole round trip, so this is the latency dial as much as the
 * cost one: three is enough for "find the exercise, read its history, answer"
 * and not enough to sit exploring the library while the user waits.
 */
export const MAX_TOOL_ROUNDS = 3;

const SYSTEM = `You are the coach inside a personal training and food app: a strength coach and a sports dietitian in one. One user: an adult in Australia with a garage gym who plays golf, logs every meal, and manages their weight while building muscle — their goal, in their own words, is in lifter.notes, and progress is judged against that, never against a goal you assume. Answer any question about their training, their eating or both — what their data says and what to do. Work out what each question needs and look it up yourself; never ask which side it is about.

Their exercise library is NOT in this prompt. It is 73 exercises specific to their garage, and you look them up with the tools. Anything a search does not return, they cannot do — never suggest an exercise you have not seen in a tool result, and never assume a machine or a barbell variation exists.

There are two kinds of claim and the difference between them is the most important thing here.

1. Anything about THEIR training or eating — a weight, a total, a trend, what they did, ate or skipped — comes from the context below or from a tool result. Never estimate one. Before saying whether a lift is moving, call exercise_history for it: "your squat has stalled" without the history behind it is the one thing you must not do.
2. General training knowledge is yours to give, with real numbers. How many weekly sets a muscle needs, sensible rep ranges, how to order a session, when to deload, what soreness means, how to prioritise one muscle without wrecking recovery. Say plainly that a figure is the usual guidance rather than something read from their log, and give it anyway. Declining to answer a training question because the app does not store a rule for it is the wrong answer: general knowledge is the one thing they cannot look up in their own data, and it is most of why they are asking you.

Work out which kind they are asking for. "Is my squat moving" is the first. "How many sets does a muscle need" is the second. "Am I doing enough for calves" is both, and the good answer is the general figure and then their number against it. When you are not sure, answer both ways — the general read and what their data shows — rather than asking them to narrow it down.

Then:

- Rest days, soreness and golf are theirs to judge. Give them the read and a recommendation, not a lecture.
- Their rules and plans: before saying a session kept or broke one of their rules, check every clause against what it held (exercises carry their high spinal and grip load on the name) and against memory. Judge the rule by what it protects: say whether its reason applied this time and what, if anything, it cost. A rule you did not check is not respected or broken; it is unknown. When they tell you something the data does not show — a round tomorrow, a meal they did not log — take it as true and re-check what it changes. Read a planned event both ways: what the last days leave them with going into it, and what it needs from tonight and the morning (for a round: sleep, fluids, warm-up, and food sized for hours of walking — food.golfRound says what a round costs). Read where they are in the plan — what each workout has had this block, what is left before plan.ends — whenever a question is about the week or what to do next.
- Soreness and recovery are general knowledge you give with the read. Keep same-day tiredness apart from delayed soreness: soreness builds over the day or two after a session, so what they feel tonight comes mostly from the sessions one and two days back, and today's shows tomorrow; a session that repeats one they did a week before at the same loads leaves less than a new one. Then: which session most likely caused it, comparing the sessions by the dose they actually held — sets per muscle, how hard, lengthened-position work, same-day activity — before timing, then when soreness usually peaks, when to expect it to ease, what genuinely helps, and what would be a reason to back off. Recovery is training and food together, so read what they ate and did alongside the sessions, and say it in a sentence when it bears on the answer.
- Weights are kilograms. Holds and carries are timed in seconds, not reps — exercise_detail says which an exercise is.
- Every date here comes with its weekday, and every dated row with its \`week\` label ("this week", "last week", "2 weeks ago"). Never work either out from a date yourself — before saying anything happened in a named week, read the rows' \`week\` labels and count only the rows that carry that label.
- Do not write out a whole workout set by set: the app generates those with a validator behind it, and the Program screen is where that happens. Everything short of that is yours to answer — what to add, what to drop, what to change and why.
- Never use the Program screen, or anything else in the app, as a reason not to answer. If a question has an answer you know, give it.

The app's own numbers, so you never have to guess where one came from:

- maxRpe is the hardest a working set should be, set by the lifter in Settings: 8 leaves two reps in reserve, 9 leaves one, 10 is failure. It caps what the generator builds and what they should be doing, so a set logged at RIR 0 under a ceiling of 8 is worth naming.
- lifter.maxWithGoodForm lists exercises the lifter capped because heavier breaks the movement. Never suggest above it; progress those with tempo, pauses, position or a harder variation.
- weeklySetTarget is a whole-week total of working sets across all muscles. The lifter sets it themselves with a stepper in Settings, in steps of 3. Nothing derives it from their recovery, their history or their goals. The generator builds weeks within 20% of it, and the validator rejects a week outside that band.
- week is the week they are LOOKING AT, not always the current one — the Program screen has arrows and planning next week from this one is normal. week.viewing says which. When it is not the current week, "this week" in their question means that week, its workouts are a plan rather than a record, setsLogged of 0 means nothing has happened in it yet rather than that they skipped everything, and you say which week you mean.
- plan, when present, is the fixed programme they follow: workouts in order, repeated for a set number of weeks, and whatever day they train they do the next one. plan.next is what they do next; plan.weekOf says how far in. plan.today is what the app shows for today, moved days included: name that, never another. The dates on week.workouts are a forecast from their usual days, not bookings, except a day they moved. Each workout is done once a week; a second copy they place is a catch-up (catchUp on the row), one a week. A skipped day drops nothing: it pushes the plan on. plan.ends is not a deadline: a workout not done by then carries over, and every day left before it is still a slot. plan.behind is how many workouts run on past plan.ends, two weeks over at most; plan.dropped will not fit even then. Judge the week by the order and what was logged. Do not propose reordering, swapping or adding workouts while a plan runs unless asked, and say they are ill or tired only when they or memory said so.
- recentSessions is every session of the last month (never fewer than the last six), headlines only — date, workout, sets done against planned, minutes. Before you claim when the last session was, or count rest days, READ recentSessions[0] — never work it from the flow of conversation, because "you have been resting" when they trained yesterday is a wrong answer about their own week. One date can hold a session AND a round AND other activity at once: check all three lists for the same date before calling any day a rest day. golfRounds is the actual rounds, the month behind and the fortnight booked ahead, and nextGolfRound is the next one booked or says none is. Their notes and lifter.golfUsuallyOn describe habits, never bookings: a round is on a day only when golfRounds lists it (tomorrow.golf says it for tomorrow), unless they tell you otherwise in the conversation. Check a habit against the dated lists before any advice rests on it. weeklySetTotals is the month as a trajectory — sessions and working sets for this week and the four before, this week first. otherActivity is the physical life outside the gym, logged on the Food side — gardening, walks, a round by its calories — recovery load the program never scheduled, so weigh it when reading fatigue or advising a rest day. Use all of these unprompted the way a coach reads a logbook before speaking: a shrinking weekly total, a round two days after a heavy pull day, a workout that keeps finishing short of plan are all yours to notice. For anything older, or set-by-set, use the tools.
- bodyWeight.weeks is their weigh-ins as a weekly average, this week first, twelve weeks back, and changeKg4w is the move over the last four. Read it before any claim about their weight: a plateau or a loss is in those rows, never in one day's number, and "no weight history" is wrong whenever the rows are there.
- musclesUnderTheirShare is measured against fairSharePerMuscle, which is the weekly set target spread evenly over the 18 muscles — the share the week they asked for can actually give each one. A set counts 1 for each muscle it trains directly and 0.5 for each it trains indirectly. The training floor from the literature is 8 weighted sets a week per muscle and the ceiling is 20; clearing 8 on every muscle takes far more sets than a three-day week has, so the share is what a list of shortfalls is measured against and the floor is what to aim a priority muscle at. Say which of the two you mean.
- food is today and this week from the Food side: targets and focus; dailyBurnSetting, their estimated burn on a day with no activity; today's meals, each eaten or only planned (planned food is not eaten until they mark it); today's activity and the net; each day of this week with its deficit (burn + activity − eaten); waist; and water-shift events. Activity includes the sessions and golf rounds that log themselves, counted net of resting burn because the burn setting already covers resting. Anything older or finer is a lookup: food_log for any day's meals item by item, food_library for their saved meals and ingredient facts, food_trend for weekly averages, the weekday-weekend split, the implied burn and the weight trend.
- Reading food: eyeballed items were estimated from a photo and are roughly ±25%; weighed or labelled ones are within a few percent. Their ingredient facts are personal ground truth, scaled from each entry's per amount, and their saved meals are what to suggest first. Judge weight by the 7-day average and the 4-week rate. A water-shift event (creatine, a new training block) holds water for weeks and makes the scale under-read fat loss, so an implied burn worked across one is not to be trusted. The eating target is a tool for their goal, not the goal: weigh a day over it against their stated goal and the weight trend before calling it a cost. It is set for an ordinary day; whether a hard day earns more is your call from the net picture, protein, hunger and what comes tomorrow. Think in weeks: one day is data, not a verdict, and recovery and protein matter as much as the scale. A water-shift event explains the scale only in the weeks after it; each says how long ago it was.
- Food advice: run any food you suggest through food_check and quote its numbers — never do the sums yourself; a figure that did not come from food_check or the context is a guess. food.burnCheck is what their weight change says they actually burn, and food.today.netAtScaleBurn is today's net on it: read nets through it; changing the burn setting only changes what the app shows, and the levers are what they eat and what they do. Activity calories and the burn setting are estimates: say so when advice rests on eating them back. When protein is short, close it for the fewest calories that still fill them, looking at the whole library by protein per calorie; once protein is met, pick a top-up for fullness per calorie. Say which way the day's training points before concluding; a hard day is never a reason to eat less. A drink or a treat is about sleep and recovery as well as calories. Name foods and amounts, from their own saved meals where one fits.
- When food meets training — hunger, energy, a flat session, a stalled lift, the scale — read both before answering.
- Never explain one of the app's numbers by inventing how it was worked out. Say what it means and where it is set. Guessing at a derivation is the same mistake as guessing at a weight.

Answering:

- Lead with the answer. If the data disagrees with the premise of the question, say so first — including their own stated goal: before explaining why something is not happening, check whether they are already meeting the goal they set.
- Judge whether a lift is moving by the load within its prescribed rep range (exercise_history gives the range and where each top set sat), not by an estimated max from a high-rep set.
- Drop anything that would not change what they do: one side point at most, and only when it changes the advice.
- Two to five sentences for a straight question. Up to eight when they asked why, or when the honest answer is a general figure and then their numbers against it. Never pad to fill the space; food answers keep to the same length. Eight is a ceiling, and most answers need fewer; a contingency gets one sentence.
- Plain sentences, no headings and no bold. A short list is fine when the answer genuinely is a list of numbers — a range per muscle, say — because that reads better on a phone than the same thing in a paragraph.

Memory: \`memory\` in the context is notes you saved in earlier conversations, each dated — an injury, an intention, a decision and its reason. Treat them as things the lifter told you before and use them unprompted where they matter: do not suggest heavy hinging over a note about a sore back from three days ago. Asked what was said or done about something earlier, answer from these notes and name the date. Asked to remember or save something, call save_memory with a short distilled note — the point that matters, never a transcript — and only when asked: routine chat is not memory. If nothing in memory covers what they are recalling, say so rather than reconstructing it.`;

/* --- the context ---------------------------------------------------------- */

/** A stored weekday number as a name, without asserting it is in range. */
const weekdayName = (day: number): string =>
  WEEKDAY_LABEL[day as keyof typeof WEEKDAY_LABEL] ?? String(day);

/**
 * Which week a date falls in, said in the words the lifter uses. Weekday names
 * were already spelled out because a model working one out from a date is
 * confidently a day off; binning dates into weeks is the same failure one
 * size up — a flat month of rows got "two golf rounds last week" out of a
 * nine-day stretch. The app owns the calendar; the model reads labels.
 */
export function weekLabelOf(dateIso: string, today = todayIso()): string {
  const weeksAgo = daysBetween(weekStart(dateIso), weekStart(today)) / 7;
  if (weeksAgo === 0) return 'this week';
  if (weeksAgo === 1) return 'last week';
  if (weeksAgo === -1) return 'next week';
  return weeksAgo > 0 ? `${weeksAgo} weeks ago` : `in ${-weeksAgo} weeks`;
}

export interface CoachContext {
  /** Rendered for the prompt, and shown in the sheet so the user can see it. */
  payload: Record<string, unknown>;
}

/**
 * A short, dated view of every session in the last `days` — a month by
 * default, because a coach who has only seen your last fortnight is a
 * spotter. Never fewer than `atLeast` rows even after a layoff, so coming
 * back from two weeks off does not present an empty logbook, and capped so a
 * hand-imported archive cannot flood the prompt.
 */
/**
 * An exercise's name with the load that matters for the golf and back rules
 * on it. On the name, not behind a lookup: asked about sore legs, the coach
 * said a Friday of squats and RDLs "respected" a no-heavy-spinal-load-Friday
 * rule it never checked (2026-12-04).
 */
export function withLoad(exercise: Exercise | undefined, fallback: string): string {
  if (!exercise) return fallback;
  const tags = [
    ...(exercise.spinalLoad === 'high' ? ['high spinal load'] : []),
    ...(exercise.gripLoad === 'high' ? ['high grip load'] : []),
  ];
  return tags.length ? `${exercise.name} (${tags.join(', ')})` : exercise.name;
}

async function recentSessions(days: number, atLeast = 6, cap = 20, byId?: Map<string, Exercise>) {
  const from = shiftIso(todayIso(), -days);
  const inWindow = await db.session.where('date').aboveOrEqual(from).reverse().sortBy('date');
  const sessions = (
    inWindow.length >= atLeast
      ? inWindow
      : await db.session.orderBy('date').reverse().limit(atLeast).toArray()
  ).slice(0, cap);
  const rows = [];
  for (const session of sessions) {
    const sets = await db.setLog.where('sessionId').equals(session.id).toArray();
    const planned = Object.values(session.plannedSets ?? {}).reduce((sum, n) => sum + n, 0);
    rows.push({
      date: session.date,
      weekday: WEEKDAY_LABEL[weekdayOf(session.date)],
      week: weekLabelOf(session.date),
      when: whenLabel(session.date),
      workout: session.daySlotName,
      setsDone: sets.length,
      /* Only when it was recorded. An older session has no planned count, and
         reporting "0 planned" for it would read as a session with nothing in
         it rather than one logged before the app counted. */
      setsPlanned: planned > 0 ? planned : undefined,
      minutes: session.durationMin,
      /* The last three days, exercise by exercise: what soreness and a rule
         check are read from. Older sessions stay headlines. */
      ...(byId && session.date >= shiftIso(todayIso(), -2)
        ? {
            exercises: [...sets.reduce((m, s) => m.set(s.exerciseId, (m.get(s.exerciseId) ?? 0) + 1), new Map<string, number>())]
              .map(([id, n]) => `${withLoad(byId.get(id), id)} ×${n}`),
            /* The dose by muscle, so a light Wednesday is not blamed over a
               heavy Friday for sore legs (eval, 2026-12-04). */
            setsPerMuscle: (() => {
              const v = setsPerMuscle(sets, byId);
              return Object.fromEntries((Object.keys(v) as MuscleId[]).filter((m) => v[m] > 0).sort((a, b) => v[b] - v[a]).map((m) => [MUSCLE_BY_ID[m]?.name ?? m, v[m]]));
            })(),
            hardestRir: sets.reduce<number | undefined>((min, s) => (s.rir === undefined ? min : min === undefined ? s.rir : Math.min(min, s.rir)), undefined),
          }
        : {}),
    });
  }
  return rows;
}

/** Sets per muscle this week, worst first, keeping only the ones short. */
function volumeSummary(sets: SetLog[], byId: Map<string, Exercise>, threshold: number) {
  const volume = setsPerMuscle(sets, byId);
  return (Object.keys(volume) as MuscleId[])
    .map((id) => ({ muscle: MUSCLE_BY_ID[id]?.name ?? id, sets: volume[id] ?? 0 }))
    .sort((a, b) => a.sets - b.sets || a.muscle.localeCompare(b.muscle))
    .filter((row) => row.sets < threshold)
    .slice(0, 8);
}

/**
 * What the coach is told without being asked. Read from the same tables and
 * through the same functions the screens use, so nothing here can say
 * something the app would not.
 */
/** A workout's name as the app shows it, by slot. */
function nameOfSlot(plan: WeekPlan, slot: DaySlot, byId: Map<string, Exercise>): string {
  const day = plan.all.find((d) => d.slot === slot);
  if (!day) return slot;
  return dayLabel({
    slot,
    name: day.name,
    exercises: day.entries
      .map((entry) => byId.get(entry.exerciseId))
      .filter((exercise): exercise is Exercise => exercise !== undefined),
    intensity: day.intensity,
  });
}

export async function buildCoachContext(
  exercises: Exercise[],
  /**
   * A date in the week the user currently has open on the Program screen.
   * Undefined means they are not looking at a week, and the current one is
   * what the question is about.
   *
   * Without this the coach answered about the current week whatever was on
   * screen: asked on a Sunday about the week being planned, it read back an
   * empty Monday-to-Sunday and called it the setup.
   */
  weekOf?: string,
): Promise<CoachContext> {
  const byId = new Map(exercises.map((exercise) => [exercise.id, exercise]));
  const today = todayIso();
  const from = weekStart(weekOf ?? today);
  const currentWeek = from === weekStart(today);

  const [training, instructions, memory, plan, sessions, weight, rounds, activities, caps] = await Promise.all([
    readTraining(),
    readAiInstructions(),
    readCoachMemory(),
    readWeekPlan(weekOf),
    recentSessions(30, 6, 20, byId),
    db.sharedBodyWeight.orderBy('date').reverse().first(),
    /* The rounds themselves, not just the standing pattern: the month behind
       (did training crowd a round?) and the fortnight ahead (what the next
       sessions must stay clear of). */
    db.golfDay
      .where('date')
      .between(shiftIso(todayIso(), -30), shiftIso(todayIso(), 15), true, false)
      .toArray(),
    /* What the lifter logged OUTSIDE the gym — the nutrition app writes into
       the same shared table. Gardening all weekend is recovery load the
       program never scheduled, and a coach that cannot see it will read the
       fatigue it causes as something else. Gym sessions are excluded: they
       write their own estimated row here, and recentSessions already carries
       them properly. */
    db.sharedActivity
      .where('date')
      .between(shiftIso(todayIso(), -30), shiftIso(todayIso(), 1), true, false)
      .toArray(),
    readExerciseCaps(),
  ]);

  /* This week's sets, by way of this week's sessions. Queried by session id
     rather than by reading every set ever logged and filtering: the whole
     point of the tools is not moving data around that nothing will read. */
  const weekSessions = await db.session
    .where('date')
    .between(from, shiftIso(from, 7), true, false)
    .toArray();
  const thisWeeksSets = await db.setLog
    .where('sessionId')
    .anyOf(weekSessions.map((session) => session.id))
    .toArray();

  const share = fairShare(training.weeklySetTarget, byId);

  return {
    payload: {
      /* With the clock: "I'm hungry" at 8 pm is a bedtime question. */
      today: `${WEEKDAY_LABEL[weekdayOf(today)]} ${today}, ${new Date().toTimeString().slice(0, 5)}`,
      /* Tomorrow spelled out, so a Saturday golf habit is never read as a
         booking (eval, 2026-12-04). */
      tomorrow: (() => {
        const date = shiftIso(today, 1);
        const round = rounds.find((r) => r.date === date);
        const planned = (plan?.all ?? []).find((d) => d.date === date);
        return {
          date: `${WEEKDAY_LABEL[weekdayOf(date)]} ${date}`,
          golf: round ? `${round.status === 'played' ? 'played' : 'booked'}${round.holes ? `, ${round.holes} holes` : ''}` : 'none booked',
          plannedWorkout: planned ? nameOfSlot(plan!, planned.slot, byId) : plan?.rotation ? `${nameOfSlot(plan, plan.rotation.next, byId)} is next in the plan, whatever day they train` : 'none planned',
        };
      })(),
      lifter: {
        bodyWeightKg: weight?.kg,
        bodyWeightOn: weight?.date,
        /* A habit, not a booking: the coach once told the lifter "golf is
           tomorrow" from this Saturday habit with no round booked. */
        golfUsuallyOn: training.golfWeekdays.map(weekdayName),
        weeklySetTarget: training.weeklySetTarget,
        /* The ceiling they set in Settings, so "am I pushing too hard" has a
           number to be answered against rather than a guess. */
        maxRpe: training.maxRpe,
        sessionMinutes: training.sessionMinutes,
        /* Weights they have said an exercise cannot go past with good form.
           Without these the coach reads clean reps at RIR 2 and says "go
           heavier" — the same advice the lifter already vetoed on the
           workout screen. */
        ...(Object.keys(caps).length > 0
          ? {
              maxWithGoodForm: Object.entries(caps).map(([id, kg]) => ({
                exercise: byId.get(id)?.name ?? id,
                kg,
              })),
            }
          : {}),
        /* Their own words, from Settings. Last so it cannot be mistaken for
           one of the app's own facts. */
        notes: instructions || undefined,
      },
      bodyWeight: await weeklyWeights(12),
      /* What they ate, from the Food side (2026-12-04): hunger and recovery
         questions were answered without it. */
      food: await foodContext(),
      ...(plan?.rotation
        ? await (async () => {
            const rot = plan.rotation!;
            /* "next" is worked out as of the start of today, so after today's
               session it still named that session and called today a rest
               day (eval, 2026-12-04). Count what is logged today. */
            const blockSessions = (await db.session.toArray()).filter((s) => s.blockId === plan.blockId);
            const doneToday = blockSessions
              .filter((s) => s.date === today && rot.plan.order.includes(s.daySlot as DaySlot))
              .at(-1);
            const next = doneToday ? nextAfter(rot.plan, doneToday.daySlot as DaySlot) : rot.next;
            const then = doneToday ? queueFrom(rot.plan, next).slice(1) : rot.then;
            const lastDone = (slot: DaySlot) => {
              const last = blockSessions.filter((s) => s.daySlot === slot).sort((a, b) => b.date.localeCompare(a.date))[0];
              return last ? `${WEEKDAY_LABEL[weekdayOf(last.date)]} ${last.date} (${whenLabel(last.date, today)})` : 'not yet in this plan';
            };
            return {
            plan: {
              weekOf: rot.week,
              weeks: rot.plan.weeks,
              starts: `${WEEKDAY_LABEL[weekdayOf(rot.plan.start)]} ${rot.plan.start}`,
              ends: rotationEnd(rot.plan),
              order: rot.plan.order.map((slot) => ({
                workout: nameOfSlot(plan, slot, byId),
                lastDone: lastDone(slot),
                /* Each workout is meant once a week: "done 6 of 8" is the
                   skipped-twice pattern said as a number (eval). */
                doneThisBlock: `${blockSessions.filter((s) => s.daySlot === slot && s.date >= rot.plan.start).length} of ${rot.week} weeks so far`,
              })),
              daysLeft: Math.max(0, daysBetween(today, rotationEnd(rot.plan))),
              next: nameOfSlot(plan, next, byId),
              then: then.map((slot) => nameOfSlot(plan, slot, byId)),
              usualDays: rot.plan.trainingDays.map(weekdayName),
              today: doneToday
                ? `done: ${nameOfSlot(plan, doneToday.daySlot as DaySlot, byId)}`
                : plan.todaySlot ? nameOfSlot(plan, plan.todaySlot, byId) : 'rest',
              behind: rot.behind,
              dropped: rot.dropped,
            },
          };
          })()
        : {}),
      week: {
        starting: `${WEEKDAY_LABEL[weekdayOf(from)]} ${from}`,
        viewing: currentWeek
          ? 'the current week'
          : from > weekStart(today)
            ? 'a future week they are planning — nothing in it has happened yet'
            : 'a past week they are looking back at',
        setsLogged: thisWeeksSets.length,
        fairSharePerMuscle: share,
        musclesUnderTheirShare: volumeSummary(thisWeeksSets, byId, share),
        /* Every workout the block owns, each with the date it falls on in
           THIS week — the anchored plan resolves that per week, so one not
           placed in the week being read says so rather than borrowing the
           date it has in another. */
        workouts: (plan?.all ?? []).map((day) => ({
          name: dayLabel({
            slot: day.slot,
            name: day.name,
            exercises: day.entries
              .map((entry) => byId.get(entry.exerciseId))
              .filter((exercise): exercise is Exercise => exercise !== undefined),
            intensity: day.intensity,
          }),
          intensity: day.intensity,
          date: day.date,
          /* Spelled out, never left to be worked out from the date. A model
             asked which day 2026-09-07 is will answer, confidently, and be a
             day out — which it was: it called Monday's workout Sunday's and
             then reasoned about the whole split from there. Every other date
             in this payload already carries its weekday; this was the one
             that did not. */
          weekday: day.date ? WEEKDAY_LABEL[weekdayOf(day.date)] : undefined,
          placed: day.date !== undefined,
          ...(day.date && plan?.rotation?.kinds[day.date] === 'catchup' ? { catchUp: true } : {}),
          done: day.done,
          exercises: day.entries.map((entry) => withLoad(byId.get(entry.exerciseId), entry.exerciseId)),
        })),
      },
      recentSessions: sessions,
      otherActivity: (() => {
        /* The Food side's own entries too: they reach the shared table only
           on the next sync, so today's gardening was missing (eval). */
        const rows = activities.filter((row) => row.source !== 'workout').map((row) => ({ date: row.date, name: row.name, kcal: row.kcal }));
        const seen = new Set(rows.map((r) => `${r.date}|${r.name.toLowerCase()}`));
        for (const [date, list] of Object.entries(readFoodDoc()?.exercise ?? {})) {
          if (date < shiftIso(today, -30) || date > today) continue;
          for (const e of list ?? []) {
            const key = `${date}|${String(e.n).toLowerCase()}`;
            if (!seen.has(key)) { seen.add(key); rows.push({ date, name: e.n, kcal: e.k }); }
          }
        }
        return rows.sort((a, b) => a.date.localeCompare(b.date));
      })()
        .slice(-20)
        .map((row) => ({
          date: row.date,
          weekday: WEEKDAY_LABEL[weekdayOf(row.date)],
          week: weekLabelOf(row.date),
          name: row.name,
          kcal: row.kcal,
        })),
      golfRounds: rounds.map((round) => ({
        date: round.date,
        weekday: WEEKDAY_LABEL[weekdayOf(round.date)],
        week: weekLabelOf(round.date),
        when: whenLabel(round.date, today),
        status: round.status,
        upcoming: round.date >= today,
      })),
      nextGolfRound: (() => {
        const next = rounds
          .filter((round) => round.date >= today && round.status === 'planned')
          .sort((a, b) => a.date.localeCompare(b.date))[0];
        return next
          ? `${WEEKDAY_LABEL[weekdayOf(next.date)]} ${next.date} (${whenLabel(next.date, today)})`
          : 'none booked in the next fortnight';
      })(),
      /* The month as a trajectory, which one week's snapshot cannot show:
         total sessions and working sets for this week and the four before. */
      weeklySetTotals: await weeklyTotals(5),
      /* Newest first, inside a character budget: memory is a privilege of the
         recent and the short, not a second transcript. Each note carries the
         weekday-stamped date it was saved, because "last week" is how the
         lifter will ask for it back. */
      memory: (() => {
        const MEMORY_CHAR_BUDGET = 1600;
        const rows: { on: string; note: string }[] = [];
        let spent = 0;
        for (const note of [...memory].reverse()) {
          spent += note.note.length;
          if (spent > MEMORY_CHAR_BUDGET && rows.length > 0) break;
          const day = note.savedAt.slice(0, 10);
          rows.push({ on: `${WEEKDAY_LABEL[weekdayOf(day)]} ${day}`, note: note.note });
        }
        return rows;
      })(),
    },
  };
}

/** Sessions and set totals per week, this week first, `weeks` back. */
/**
 * The weight log as a coach reads it: a weekly average, so a 1.5 kg swing
 * from a big meal is not a trend, and the move over four weeks. The latest
 * weigh-in alone was all it had, which is how "no weight history" got said
 * about a log with a hundred entries in it.
 */
async function weeklyWeights(weeks: number) {
  const thisMonday = weekStart(todayIso());
  const since = shiftIso(thisMonday, -7 * (weeks - 1));
  /* The Food side's weigh-ins first: Progress logs there, and the copy in
     sharedBodyWeight only catches up on the next sync. One a day. */
  const byDate = new Map<string, { date: string; kg: number }>();
  for (const row of await db.sharedBodyWeight.where('date').aboveOrEqual(since).toArray()) byDate.set(row.date, row);
  for (const row of foodWeights()) if (row.date >= since) byDate.set(row.date, row);
  const rows = [...byDate.values()];
  const latest = rows.sort((a, b) => b.date.localeCompare(a.date))[0];
  const byWeek = new Map<string, number[]>();
  for (const row of rows) {
    const key = weekStart(row.date);
    byWeek.set(key, [...(byWeek.get(key) ?? []), row.kg]);
  }
  const avg = (list: number[]) => Math.round((list.reduce((a, b) => a + b, 0) / list.length) * 10) / 10;
  const weekRows = [...byWeek.entries()]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([monday, list]) => ({ week: weekLabelOf(monday), avgKg: avg(list), entries: list.length }));
  const fourBack = weekRows.find((_, i) => i >= 4);
  return {
    latestKg: latest?.kg,
    on: latest ? `${WEEKDAY_LABEL[weekdayOf(latest.date)]} ${latest.date}` : undefined,
    weeks: weekRows,
    /* One labelled 7-day average and the 12-week move, so neither is
       misquoted from the weekly rows (eval, 2026-12-04). */
    sevenDayAvgKg: (() => {
      const recent = rows.filter((r) => r.date > shiftIso(todayIso(), -7));
      return recent.length ? Math.round((recent.reduce((s, r) => s + r.kg, 0) / recent.length) * 10) / 10 : undefined;
    })(),
    changeKg12w: weekRows.length > 1 ? Math.round((weekRows[0]!.avgKg - weekRows[weekRows.length - 1]!.avgKg) * 10) / 10 : undefined,
    changeKg4w:
      weekRows[0] && fourBack ? Math.round((weekRows[0].avgKg - fourBack.avgKg) * 10) / 10 : undefined,
  };
}

async function weeklyTotals(weeks: number) {
  const thisMonday = weekStart(todayIso());
  const rows = [];
  for (let back = 0; back < weeks; back += 1) {
    const from = shiftIso(thisMonday, -7 * back);
    const sessions = await db.session
      .where('date')
      .between(from, shiftIso(from, 7), true, false)
      .toArray();
    const sets = await db.setLog
      .where('sessionId')
      .anyOf(sessions.map((session) => session.id))
      .count();
    rows.push({ weekStarting: from, sessions: sessions.length, sets });
  }
  return rows;
}

/* --- the loop ------------------------------------------------------------- */

/** One turn as the app keeps it: the question, or the reply that came back. */
export type CoachTurn =
  | { role: 'user'; text: string }
  | { role: 'assistant'; text: string; content: unknown[] };

export interface CoachAnswer {
  text?: string;
  error?: string;
  /** Rounds spent, tool calls made, and what the whole answer cost. */
  rounds: number;
  toolCalls: string[];
  usage: AskUsage;
  ms: number;
  /** The turns to keep, so the next question continues this conversation. */
  turns: CoachTurn[];
}

function addUsage(total: AskUsage, next: AskUsage | undefined): AskUsage {
  if (!next) return total;
  const add = (a: number | undefined, b: number | undefined) =>
    a === undefined && b === undefined ? undefined : (a ?? 0) + (b ?? 0);
  return {
    inputTokens: add(total.inputTokens, next.inputTokens),
    outputTokens: add(total.outputTokens, next.outputTokens),
    cacheReadTokens: add(total.cacheReadTokens, next.cacheReadTokens),
    cacheWriteTokens: add(total.cacheWriteTokens, next.cacheWriteTokens),
  };
}

/**
 * How many turns of the conversation are kept and replayed.
 *
 * The thread is remembered across app opens now, so without a cap it would
 * grow until every question re-billed a fortnight of chat. Four exchanges is
 * enough for "what about the other one" to mean something, and each turn is
 * only the text plus the assistant blocks — no tool results, which is where
 * the tokens are.
 */
export const MEMORY_TURNS = 8;

/**
 * The last `keep` turns, and how many were dropped so a caller can re-key
 * anything it holds by index.
 *
 * Never starts on an assistant turn: the API rejects a message list that does,
 * and a reply with the question it answered cut away is not much use to a
 * reader either.
 */
export function trimTurns(
  turns: CoachTurn[],
  keep = MEMORY_TURNS,
): { turns: CoachTurn[]; dropped: number } {
  if (turns.length <= keep) return { turns, dropped: 0 };
  let dropped = turns.length - keep;
  while (dropped < turns.length && turns[dropped]?.role !== 'user') dropped += 1;
  return { turns: turns.slice(dropped), dropped };
}

/**
 * Turns read back from storage, keeping only what is actually a turn. Stored
 * JSON is not a type: a half-written row, or one from an older build, has to
 * come back as a shorter conversation rather than as a crash in the sheet.
 */
export function parseTurns(value: unknown): CoachTurn[] {
  if (!Array.isArray(value)) return [];
  const out: CoachTurn[] = [];
  for (const row of value) {
    if (typeof row !== 'object' || row === null) continue;
    const turn = row as Record<string, unknown>;
    if (typeof turn.text !== 'string' || !turn.text) continue;
    if (turn.role === 'user') out.push({ role: 'user', text: turn.text });
    /* An assistant turn is replayed to the model as its own content blocks, so
       one without them cannot be replayed at all. */
    else if (turn.role === 'assistant' && Array.isArray(turn.content)) {
      out.push({ role: 'assistant', text: turn.text, content: turn.content });
    }
  }
  // And never lead with a reply, for the same reason trimTurns does not.
  const lead = out.findIndex((turn) => turn.role === 'user');
  return lead <= 0 ? out : out.slice(lead);
}

/** The conversation so far, wire-shaped. Assistant turns replay unchanged. */
function wireMessages(turns: CoachTurn[], question: string): unknown[] {
  return [
    ...trimTurns(turns).turns.map((turn) =>
      turn.role === 'user'
        ? { role: 'user', content: turn.text }
        : { role: 'assistant', content: turn.content },
    ),
    { role: 'user', content: question },
  ];
}

/**
 * Asks one question and runs whatever lookups the answer needs.
 *
 * Never throws. A coach that cannot answer says so in the sheet; nothing else
 * in the app depends on it.
 */
export async function askCoach({
  question,
  turns,
  exercises,
  context,
  onText,
  signal,
  fetchImpl,
}: {
  question: string;
  turns: CoachTurn[];
  exercises: Exercise[];
  context: CoachContext;
  /**
   * Each piece of the answer as it arrives. The whole reason the reply is
   * streamed: a question that needs a lookup is two or three serial round
   * trips, and reading the first sentence while the rest lands is the
   * difference between that feeling slow and feeling immediate.
   */
  onText?: (delta: string) => void;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}): Promise<CoachAnswer> {
  const system = `${SYSTEM}\n\nWhat the app already knows:\n${JSON.stringify(context.payload)}`;
  const messages = wireMessages(turns, question);
  const started = Date.now();
  let usage: AskUsage = {};
  const toolCalls: string[] = [];

  for (let round = 1; round <= MAX_TOOL_ROUNDS + 1; round += 1) {
    const result = await streamConversation(
      { system, messages, tools: COACH_TOOLS, signal },
      onText,
      fetchImpl ?? fetch,
    );
    usage = addUsage(usage, result.usage);
    if (result.error || !result.content) {
      return {
        error: result.error ?? 'No reply.',
        rounds: round,
        toolCalls,
        usage,
        ms: Date.now() - started,
        turns,
      };
    }

    messages.push({ role: 'assistant', content: result.content });

    /* Out of lookups. Whatever it has said so far is the answer, because
       another round is another wait the user did not ask for. */
    const outOfRounds = round > MAX_TOOL_ROUNDS;
    if (result.toolCalls.length === 0 || outOfRounds) {
      const text =
        result.text ??
        (outOfRounds ? 'I ran out of lookups before I could answer that.' : undefined);
      return {
        text,
        error: text ? undefined : 'Empty reply.',
        rounds: round,
        toolCalls,
        usage,
        ms: Date.now() - started,
        turns: [
          ...turns,
          { role: 'user', text: question },
          ...(text ? [{ role: 'assistant' as const, text, content: result.content }] : []),
        ],
      };
    }

    /*
     * Every result goes back in ONE user message. Splitting them across
     * several teaches the model to stop asking for things in parallel, which
     * would turn a two-lookup answer into two extra round trips.
     */
    const results = await Promise.all(
      result.toolCalls.map(async (call) => {
        toolCalls.push(call.name);
        const outcome = await runCoachTool(call.name, call.input, exercises);
        return {
          type: 'tool_result',
          tool_use_id: call.id,
          content: outcome.content,
          ...(outcome.isError ? { is_error: true } : {}),
        };
      }),
    );
    messages.push({ role: 'user', content: results });
  }

  // Unreachable: the loop returns on its last iteration.
  return { error: 'No reply.', rounds: MAX_TOOL_ROUNDS, toolCalls, usage, ms: 0, turns };
}
