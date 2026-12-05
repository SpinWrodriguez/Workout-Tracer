import { useState } from 'react';
import type { Block, DaySlot } from '../db/types';
import { longDate, todayIso, weekStart } from '../lib/format';
import { WEEKDAY_LABEL, type Weekday } from '../lib/golf';
import { tap } from '../lib/haptics';
import {
  CATCH_UP_WEEKS,
  planBalance,
  nextFrom,
  rotationEnd,
  rotationWeekOf,
  writeRotation,
  type Rotation,
} from '../lib/rotation';
import { HapticTick } from './HapticTick';
import { Card, Label, SegmentedToggle } from './Layout';
import { Sheet } from './Sheet';
import type { WorkoutGuide } from '../lib/workoutGuide';
import type { DatePlan } from '../lib/program';
import type { BlockExercise, Exercise } from '../db/types';
import { MiniMap, PlanLevels } from './PlanLevels';
import { workoutTopMuscles } from '../lib/planLevels';

/* -------------------------------------------------------------------------- */
/*  The plan, at the top of Program: the order, the usual days, the week.      */
/*                                                                            */
/*  No plan: a way to make one from the workouts already on the shelf. With    */
/*  one: Week N of W, the order with the next workout marked, the usual days   */
/*  (editable, they are only a forecast), and End plan behind a confirm.      */
/* -------------------------------------------------------------------------- */

const ALL_DAYS: Weekday[] = [1, 2, 3, 4, 5, 6, 7];

/** The guide in three words for a list row: "Lower · heavy legs, grip". */
function shortGuide(guide: WorkoutGuide | undefined): string {
  if (!guide) return 'empty';
  if (guide.golfSafe) return `${guide.body} · golf-safe`;
  const loads = [guide.heavyLegs ? 'heavy legs' : '', guide.grip ? 'grip' : '', guide.spine && !guide.heavyLegs ? 'heavy spine' : ''].filter(Boolean);
  return `${guide.body} · ${loads.join(', ')} · not the day before golf`;
}
const WEEK_OPTIONS = ['6', '8', '10'] as const;

export function RotationCard({
  block,
  rotation,
  sessions,
  slots,
  labelFor,
  guideFor,
  entries,
  exercisesById,
  golfWeekdays,
  dates = {},
}: {
  block: Block;
  rotation: Rotation | undefined;
  /** This block's moved and cleared days, which change how many days are left. */
  dates?: DatePlan;
  sessions: { date: string; slot: DaySlot }[];
  /** Every workout the block defines, in slot order. */
  slots: DaySlot[];
  labelFor: (slot: DaySlot) => string;
  /** Where each workout fits, read off its lifts. */
  guideFor: (slot: DaySlot) => WorkoutGuide | undefined;
  /** Every row of the block, so a week of the order can be put on the body map. */
  entries: BlockExercise[];
  exercisesById: Map<string, Exercise>;
  golfWeekdays: Weekday[];
}) {
  const [setup, setSetup] = useState(false);
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [daysOpen, setDaysOpen] = useState(false);
  const today = todayIso();

  /* Back in a fold (2026-12-05). Removed as noise, it took with it the one
     place to see or fix the usual days, and the catch-up count rests on
     them: one usual day fewer and a plan behind reads as finished. */
  const toggleDay = (day: Weekday) => {
    if (!rotation) return;
    const days = rotation.trainingDays.includes(day)
      ? rotation.trainingDays.filter((d) => d !== day)
      : [...rotation.trainingDays, day].sort((a, b) => a - b);
    void writeRotation(block.id, { ...rotation, trainingDays: days });
  };

  if (!rotation) {
    return (
      <>
        <Card title="Plan" className="mb-3">
          <p className="text-[13px] font-medium text-text-dim">
            Put your workouts in order and repeat them for a few weeks. Whatever day you
            train, you get the next one; nothing is pinned to a weekday.
          </p>
          <button
            type="button"
            disabled={slots.length === 0}
            onClick={() => setSetup(true)}
            className="h-cta mt-3 w-full rounded-full bg-cta font-semibold text-bg disabled:bg-surface-2 disabled:text-text-faint"
          >
            Make a plan
          </button>
        </Card>
        {setup && (
          <SetupSheet
            slots={slots}
            labelFor={labelFor}
            guideFor={guideFor}
            entries={entries}
            exercisesById={exercisesById}
            golfWeekdays={golfWeekdays}
            onClose={() => setSetup(false)}
            onStart={(next) => {
              void writeRotation(block.id, next).then(() => setSetup(false));
            }}
          />
        )}
      </>
    );
  }

  const week = rotationWeekOf(rotation, today);
  const next = nextFrom(rotation, sessions, today);
  const balance = planBalance(rotation, sessions, dates, today);
  const monday = weekStart(today);
  const thisWeek = new Set(
    sessions.filter((s) => s.date >= monday && s.date <= today).map((s) => s.slot),
  );
  const past = week > rotation.weeks;
  /* Past the last week with workouts still to do is catch-up, not done. */
  const finished = past && balance.remaining === 0;
  const title = finished
    ? 'Plan finished'
    : past
      ? `Plan · catch-up · ${balance.remaining} to go`
      : week < 1
        ? `Plan starts ${longDate(rotation.start)}`
        : `Plan · Week ${week} of ${rotation.weeks}`;

  return (
    <Card title={title} className="mb-3">
      <div
        className="grid gap-[3px]"
        style={{ gridTemplateColumns: `repeat(${rotation.weeks}, 1fr)` }}
        aria-label={`Week ${week} of ${rotation.weeks}`}
      >
        {Array.from({ length: rotation.weeks }, (_, i) => (
          <span
            key={i}
            className="h-2 rounded-[3px]"
            style={{
              background:
                i + 1 < week || finished
                  ? 'var(--color-volume)'
                  : i + 1 === week
                    ? 'color-mix(in srgb, var(--color-volume) 45%, var(--color-surface-2))'
                    : 'var(--color-surface-2)',
            }}
          />
        ))}
      </div>
      <p className="mt-1 text-[12px] font-medium text-text-dim">
        {longDate(rotation.start)} to {longDate(rotationEnd(rotation))}.{' '}
        {balance.behind > 0
          ? past
            ? 'Catching up the skipped workouts, then the calendar is empty.'
            : ''
          : 'After that the calendar is empty until the next plan.'}
      </p>
      {/* The sum every catch-up line rests on, said plainly so a wrong
          number (usual days, or sessions counted twice) can be seen. */}
      <p className="mt-1 text-[12px] font-medium text-text-dim">
        {balance.done} of {balance.target} workouts done · {balance.remaining} to go
      </p>
      {/* This week as a checklist: each workout once a week, any day. One the
          week ends without carries over as a catch-up. */}
      {!finished && week >= 1 && (
        <p className="mt-1 text-[12.5px] font-medium" aria-label="This week">
          <span className="text-text-dim">This week: </span>
          {rotation.order.map((slot, i) => {
            const ticked = thisWeek.has(slot);
            return (
              <span key={slot} className={ticked ? 'text-text-dim' : 'font-semibold'}>
                {i > 0 ? ' · ' : ''}
                {ticked ? '✓ ' : ''}
                {labelFor(slot)}
              </span>
            );
          })}
        </p>
      )}
      {/* A skip pushes the plan on rather than dropping a workout, so say
          what that costs and how to win it back. */}
      {balance.behind > 0 && !past && (
        <p className="mt-1.5 text-[12.5px] font-semibold" style={{ color: 'var(--color-warn)' }}>
          {balance.behind} workout{balance.behind === 1 ? '' : 's'} behind, so the plan runs to week{' '}
          {Math.min(rotation.weeks + CATCH_UP_WEEKS, rotation.weeks + Math.ceil(balance.behind / Math.max(1, rotation.order.length)))}
          . A catch-up day in any week wins one back.
          {balance.dropped > 0
            ? ` ${CATCH_UP_WEEKS} weeks over is the limit, so ${balance.dropped} will be dropped.`
            : ''}
        </p>
      )}

      <Label className="mt-3 block">In order</Label>
      <ol className="mt-1.5 flex flex-col gap-1.5" aria-label="Workouts in order">
        {rotation.order.map((slot) => {
          const isNext = slot === next && !finished;
          return (
            <li
              key={slot}
              className={`flex items-center gap-3 rounded-xl px-3 py-2 ${
                isNext ? 'bg-cta text-bg' : 'bg-surface-2'
              }`}
            >
              <span className="w-5 text-[13px] font-bold">{slot}</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[14px] font-semibold">{labelFor(slot)}</span>
                <span className={`block text-[11px] font-medium ${isNext ? 'opacity-80' : 'text-text-dim'}`}>
                  {shortGuide(guideFor(slot))}
                </span>
              </span>
              <span className={`shrink-0 text-[11px] font-medium ${isNext ? 'opacity-80' : 'text-text-dim'}`}>
                {isNext ? 'next' : ''}
              </span>
              <MiniMap entries={entries.filter((row) => row.daySlot === slot)} exercisesById={exercisesById} />
            </li>
          );
        })}
      </ol>

      <div className="mt-3">
        <PlanLevels
          order={rotation.order}
          entries={entries}
          exercisesById={exercisesById}
        />
      </div>

      <button
        type="button"
        aria-expanded={daysOpen}
        onClick={() => setDaysOpen((open) => !open)}
        className="mt-3 flex w-full items-center justify-between text-left text-[13px] font-semibold"
      >
        <span>
          Usual days{' '}
          <span className="font-medium text-text-dim">
            {rotation.trainingDays.length ? rotation.trainingDays.map((d) => WEEKDAY_LABEL[d]).join(', ') : 'none'}
          </span>
        </span>
        <span className="text-text-dim">{daysOpen ? '▴' : '▾'}</span>
      </button>
      {daysOpen && (
        <>
          <div className="mt-1.5 grid grid-cols-7 gap-1" role="group" aria-label="Days I usually train">
            {ALL_DAYS.map((day) => (
              <DayChip
                key={day}
                day={day}
                on={rotation.trainingDays.includes(day)}
                golf={golfWeekdays.includes(day)}
                onClick={() => toggleDay(day)}
              />
            ))}
          </div>
          <p className="mt-1.5 text-[12px] font-medium text-text-dim">
            Where the week strip pencils workouts in. The plan counts each workout once a week, on any day.
          </p>
        </>
      )}

      {!confirmEnd ? (
        <button
          type="button"
          onClick={() => setConfirmEnd(true)}
          className="mt-3 rounded-lg bg-surface-2 px-2.5 py-1 text-[12px] font-medium text-text-dim"
        >
          End plan…
        </button>
      ) : (
        <div className="mt-3 rounded-xl bg-surface-2 p-3">
          <p className="text-[14px] font-semibold">End the plan?</p>
          <p className="mt-0.5 text-[12px] font-medium text-text-dim">
            Every set you logged stays. The workouts stay on the shelf; only the order and
            the forecast go.
          </p>
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              onClick={() => setConfirmEnd(false)}
              className="rounded-lg bg-surface px-3 py-1.5 text-[12px] font-semibold"
            >
              Keep it
            </button>
            <button
              type="button"
              onClick={() => void writeRotation(block.id, undefined)}
              className="rounded-lg px-3 py-1.5 text-[12px] font-semibold"
              style={{ background: 'var(--color-danger)', color: 'var(--color-danger-text)' }}
            >
              End plan
            </button>
          </div>
        </div>
      )}
    </Card>
  );
}

function DayChip({
  day,
  on,
  golf,
  onClick,
}: {
  day: Weekday;
  on: boolean;
  golf: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      aria-label={`${WEEKDAY_LABEL[day]}${golf ? ', golf' : ''}`}
      onClick={() => {
        tap();
        onClick();
      }}
      className={`relative flex flex-col items-center rounded-xl py-2 text-[12.5px] font-semibold ${
        on ? 'bg-cta text-bg' : 'bg-surface-2 text-text-dim'
      }`}
    >
      {WEEKDAY_LABEL[day]}
      <span className="text-[9px] font-bold uppercase opacity-70">{golf ? 'golf' : ' '}</span>
      <HapticTick radius={12} />
    </button>
  );
}

/* --- making one -------------------------------------------------------------- */

function SetupSheet({
  slots,
  labelFor,
  guideFor,
  entries,
  exercisesById,
  golfWeekdays,
  onClose,
  onStart,
}: {
  slots: DaySlot[];
  labelFor: (slot: DaySlot) => string;
  guideFor: (slot: DaySlot) => WorkoutGuide | undefined;
  entries: BlockExercise[];
  exercisesById: Map<string, Exercise>;
  golfWeekdays: Weekday[];
  onClose: () => void;
  onStart: (rotation: Rotation) => void;
}) {
  const today = todayIso();
  const [order, setOrder] = useState<DaySlot[]>([]);
  const [days, setDays] = useState<Weekday[]>([1, 3, 5]);
  const [weeks, setWeeks] = useState<(typeof WEEK_OPTIONS)[number]>('8');
  const [start, setStart] = useState(weekStart(today));

  const toggleSlot = (slot: DaySlot) =>
    setOrder((prev) => (prev.includes(slot) ? prev.filter((s) => s !== slot) : [...prev, slot]));
  const toggleDay = (day: Weekday) =>
    setDays((prev) => (prev.includes(day) ? prev.filter((d) => d !== day) : [...prev, day].sort((a, b) => a - b)));

  const ready = order.length >= 2 && days.length >= 1 && start !== '';

  return (
    <Sheet
      title="New plan"
      onClose={onClose}
      footer={
        <button
          type="button"
          disabled={!ready}
          onClick={() =>
            onStart({
              order,
              trainingDays: days,
              start,
              weeks: Number(weeks),
            })
          }
          className="h-cta w-full rounded-full bg-cta font-semibold text-bg disabled:bg-surface-2 disabled:text-text-faint"
        >
          {order.length < 2 ? 'Pick at least two workouts' : `Start plan · ${longDate(start)}`}
        </button>
      }
    >
      <div className="rounded-2xl bg-surface p-4">
        <span className="card-title">Workouts, in order</span>
        <p className="mt-1 text-[13px] font-medium text-text-dim">
          Tap in the order you want them to repeat. Put an upper day between two lower
          days, and the golf-safe one where it can land on the day before golf.
        </p>
        <div className="mt-2 flex flex-col gap-1.5">
          {slots.map((slot) => {
            const at = order.indexOf(slot);
            const picked = at !== -1;
            return (
              <div key={slot} className="flex items-center gap-2">
                <button
                  type="button"
                  aria-pressed={picked}
                  aria-label={picked ? `${at + 1}. ${labelFor(slot)}` : labelFor(slot)}
                  onClick={() => toggleSlot(slot)}
                  className={`flex min-w-0 flex-1 items-center gap-3 rounded-xl px-3 py-2.5 text-left ${
                    picked ? 'bg-cta text-bg' : 'bg-surface-2'
                  }`}
                >
                  <span className="w-5 text-[13px] font-bold tabular-nums">{picked ? at + 1 : '·'}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[14px] font-semibold">{labelFor(slot)}</span>
                    <span className={`block text-[11px] font-medium ${picked ? 'opacity-80' : 'text-text-dim'}`}>
                      {guideFor(slot)?.line ?? 'Empty'}
                    </span>
                    <span className={`block text-[11px] font-medium ${picked ? 'opacity-80' : 'text-text-faint'}`}>
                      {workoutTopMuscles(entries.filter((row) => row.daySlot === slot), exercisesById) || 'no sets'}
                    </span>
                  </span>
                </button>
                <MiniMap entries={entries.filter((row) => row.daySlot === slot)} exercisesById={exercisesById} />
              </div>
            );
          })}
        </div>
      </div>

      <div className="mt-3 rounded-2xl bg-surface p-4">
        <PlanLevels
          order={order}
          entries={entries}
          exercisesById={exercisesById}
          defaultOpen
        />
      </div>

      <div className="mt-3 rounded-2xl bg-surface p-4">
        <span className="card-title">Days I usually train</span>
        <div className="mt-2 grid grid-cols-7 gap-1" role="group" aria-label="Days I usually train">
          {ALL_DAYS.map((day) => (
            <DayChip key={day} day={day} on={days.includes(day)} golf={golfWeekdays.includes(day)} onClick={() => toggleDay(day)} />
          ))}
        </div>
        <p className="mt-2 text-[12px] font-medium text-text-dim">
          Only a forecast. Golf in the morning is a normal training day; the day before
          keeps grip and heavy back work off, so the golf-safe workout goes there.
        </p>
      </div>

      <div className="mt-3 rounded-2xl bg-surface p-4">
        <div className="flex items-center justify-between gap-3">
          <span className="card-title">Weeks</span>
          <div className="w-44">
            <SegmentedToggle options={WEEK_OPTIONS} value={weeks} onChange={setWeeks} />
          </div>
        </div>
        <label className="mt-3 flex items-center justify-between gap-3">
          <span className="card-title">Starts</span>
          <input
            type="date"
            value={start}
            aria-label="Start date"
            onChange={(event) => setStart(event.target.value)}
            className="rounded-lg bg-surface-2 px-2.5 py-1.5 text-[14px] font-medium"
          />
        </label>
        <p className="mt-2 text-[12px] font-medium text-text-dim">
          Weeks run Monday to Sunday. Week 1 is the week of the start date.
        </p>
      </div>
    </Sheet>
  );
}
