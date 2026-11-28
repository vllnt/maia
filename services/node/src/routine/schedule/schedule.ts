import {
  findEventKind,
  MIN_ROUTINE_INTERVAL_MINUTES,
  type RoutineEventSchedule,
  type RoutineSchedule,
} from "@maiaos/protocol";
import { Cron, Result } from "effect";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";

/** A schedule's fields in a fixed order, so the digest never depends on the order a client sent them. */
export const scheduleBinding = (schedule: RoutineSchedule) => {
  if ("event" in schedule) return { event: schedule.event };
  if ("at" in schedule) return { at: schedule.at };
  if ("everyMinutes" in schedule)
    return { everyMinutes: schedule.everyMinutes, startsAt: schedule.startsAt };
  return { expression: schedule.expression, timezone: schedule.timezone };
};

/** A precheck runs before a time fire, so an event routine takes none. */
export const requirePrecheckOnTimeSchedule = (parameters: {
  readonly precheck?: unknown;
  readonly schedule: RoutineSchedule;
}): void => {
  if (parameters.precheck !== undefined && "event" in parameters.schedule)
    throw makeNodeRuntimeError(
      "routine_schedule_invalid",
      "A precheck runs before a time fire; an event routine takes none.",
    );
};

/** A catch-up fire reports at most this number of folded slots, so the count stays cheap. */
const MAX_COUNTED_MISSED_SLOTS = 1000;
const MINUTES_PER_DAY = 1440;
const MS_PER_MINUTE = 60_000;
const MS_PER_DAY = MINUTES_PER_DAY * MS_PER_MINUTE;

/** A schedule that fires at instants: every schedule but an event one. */
type TimeSchedule = Exclude<RoutineSchedule, RoutineEventSchedule>;

/**
 * The slots of a time schedule, the UTC instants it fires at. A cron schedule
 * reads its expression in its time zone. An interval schedule fires at its
 * start and every step after it, counted from that start and never from the
 * last run, in real minutes that ignore clock changes. A once schedule has one
 * slot.
 */
export type Slots =
  | { readonly at: string; readonly kind: "once" }
  | { readonly cron: Cron.Cron; readonly kind: "cron" }
  | {
      readonly kind: "interval";
      readonly startsAtMs: number;
      readonly stepMs: number;
    };

type IntervalSlots = Extract<Slots, { readonly kind: "interval" }>;

const invalid = (reason: string) =>
  makeNodeRuntimeError(
    "routine_schedule_invalid",
    `The routine schedule is invalid: ${reason}.`,
  );

/**
 * The time schedule's parsed form. The protocol has checked that an instant
 * names a real moment, so a cron expression or time zone is what can fail
 * here, and an event schedule, which has no slots, fails too.
 */
export const parseSchedule = (schedule: RoutineSchedule): Slots => {
  if ("event" in schedule)
    throw makeNodeRuntimeError(
      "routine_schedule_invalid",
      "An event routine has no slots.",
    );
  if ("at" in schedule) return { at: schedule.at, kind: "once" };
  if ("everyMinutes" in schedule)
    return {
      kind: "interval",
      startsAtMs: Date.parse(schedule.startsAt),
      stepMs: schedule.everyMinutes * MS_PER_MINUTE,
    };
  return {
    cron: Result.getOrThrowWith(
      Cron.parse(schedule.expression, schedule.timezone),
      (error) => invalid(error.message),
    ),
    kind: "cron",
  };
};

/** `Cron` stores a wildcard field as an empty set. */
const allowed = (values: ReadonlySet<number>, count: number): number[] =>
  values.size === 0
    ? Array.from({ length: count }, (_, index) => index)
    : [...values];

/**
 * The shortest gap, in minutes, between two fires of a cron schedule. Every
 * matching day repeats the same times of day, so the gaps are those between
 * sorted times and from the last time of a day to the first of the next.
 */
const shortestCronGapMinutes = (cron: Cron.Cron): number => {
  const times = allowed(cron.hours, 24)
    .flatMap((hour) =>
      allowed(cron.minutes, 60).map((minute) => hour * 60 + minute),
    )
    .toSorted((left, right) => left - right);
  const first = times[0] ?? 0;
  return Math.min(
    ...times.map(
      (time, index) => (times[index + 1] ?? first + MINUTES_PER_DAY) - time,
    ),
  );
};

/** The shortest gap, in minutes, between two fires; a once schedule has none. */
const shortestGapMinutes = (slots: Slots): number => {
  switch (slots.kind) {
    case "cron":
      return shortestCronGapMinutes(slots.cron);
    case "interval":
      return slots.stepMs / MS_PER_MINUTE;
    case "once":
      return Number.POSITIVE_INFINITY;
  }
};

/** Parses the schedule and refuses one that fires faster than the shortest allowed interval. */
export const validateSchedule = (schedule: TimeSchedule): Slots => {
  const slots = parseSchedule(schedule);
  const gap = shortestGapMinutes(slots);
  if (gap < MIN_ROUTINE_INTERVAL_MINUTES)
    throw makeNodeRuntimeError(
      "routine_interval_too_short",
      `The routine fires every ${String(gap)} minutes; the minimum interval is ${String(MIN_ROUTINE_INTERVAL_MINUTES)} minutes.`,
    );
  return slots;
};

/**
 * The first cron fire strictly after `after`. A local time the clock repeats
 * fires once, at its first pass, so `Cron.next` from inside the repeated hour
 * returns a first-pass instant before `after`; the search goes on from there
 * until a slot lies after `after`. Slots move forward in UTC and never back. A
 * local time the clock skips fires once, shifted by the change.
 */
const nextCronSlot = (cron: Cron.Cron, after: string): string => {
  const firstPass = (from: string): string => {
    const slot = Cron.next(cron, from).toISOString();
    return slot > after ? slot : firstPass(slot);
  };
  return firstPass(after);
};

const intervalSlot = ({ startsAtMs, stepMs }: IntervalSlots, step: number) =>
  new Date(startsAtMs + step * stepMs).toISOString();

/**
 * The first slot strictly after `after`, or none once a once schedule's one
 * slot has passed. An interval's slots are `startsAt + k * step`, so the next
 * one never depends on when the last one ran.
 */
export const nextSlot = (slots: Slots, after: string): string | undefined => {
  switch (slots.kind) {
    case "cron":
      return nextCronSlot(slots.cron, after);
    case "interval": {
      const elapsed = Date.parse(after) - slots.startsAtMs;
      return intervalSlot(
        slots,
        elapsed < 0 ? 0 : Math.floor(elapsed / slots.stepMs) + 1,
      );
    }
    case "once":
      return slots.at > after ? slots.at : undefined;
  }
};

/** The next `count` fires after `after`, in order; fewer when the schedule ends. */
export const nextSlots = (
  slots: Slots,
  after: string,
  count: number,
): readonly string[] => {
  const slot = count <= 0 ? undefined : nextSlot(slots, after);
  return slot === undefined ? [] : [slot, ...nextSlots(slots, slot, count - 1)];
};

/**
 * Admits a schedule a person proposes and lists its first `count` slots after
 * `after`: a time schedule no faster than the shortest allowed interval gives
 * its slots, and one with no slot after `after` fails; an event schedule needs
 * a kind the registry names and has no slots.
 */
export const admitSchedule = (
  schedule: RoutineSchedule,
  after: string,
  count: number,
): readonly string[] => {
  if (!("event" in schedule)) {
    const slots = nextSlots(validateSchedule(schedule), after, count);
    if (slots.length === 0 && count > 0)
      throw invalid(`it has no slot after ${after}`);
    return slots;
  }
  if (findEventKind(schedule.event) === undefined)
    throw makeNodeRuntimeError(
      "routine_event_unknown",
      `The event kind ${schedule.event} is not registered.`,
    );
  return [];
};

/** Counts the cron slots after `from` and before `until`, up to the bound. */
const cronSlotsBefore = (
  cron: Cron.Cron,
  from: string,
  until: string,
): number => {
  const count = (after: string, counted: number): number => {
    if (counted >= MAX_COUNTED_MISSED_SLOTS) return counted;
    const slot = nextCronSlot(cron, after);
    return slot < until ? count(slot, counted + 1) : counted;
  };
  return count(from, 0);
};

export type DueSlot = {
  /** The earlier slots this fire folds in; absent for an on-time fire. */
  readonly missed?: number;
  /** The first slot after `now`; absent when the schedule has no slot left. */
  readonly next?: string;
  /** The latest slot at or before `now`: the one fire to run. */
  readonly slot: string;
};

/** The last cron slot at or before `now`, walking forward from `from`, itself a slot. */
const latestCronSlotFrom = (
  cron: Cron.Cron,
  from: string,
  now: string,
): string => {
  const following = nextCronSlot(cron, from);
  return following > now ? from : latestCronSlotFrom(cron, following, now);
};

/**
 * A slot at or before `bound`, no later than the latest one, found without
 * walking from `due`: `due` itself once the search reaches it. `Cron.prev` fails
 * when its search lands on a local time the clock skips, so a failed search
 * retries from a day earlier, where it succeeds.
 */
const priorCronSlot = (cron: Cron.Cron, bound: number, due: string): string => {
  if (bound <= Date.parse(due)) return due;
  const found = Result.try(() => Cron.prev(cron, new Date(bound)));
  return Result.isSuccess(found)
    ? found.success.toISOString()
    : priorCronSlot(cron, bound - MS_PER_DAY, due);
};

/**
 * Folds every cron slot from `due` through `now` into one fire at the latest
 * slot. `Cron.prev` ignores milliseconds, so the bound one second past `now`
 * keeps a slot at `now` and never a later one. It also lands on a first-pass
 * instant before the true latest slot inside a repeated hour, so the walk
 * forward from it, and never from before `due`, settles the slot.
 */
const cronDueSlot = (cron: Cron.Cron, due: string, now: string): DueSlot => {
  const bound = Math.floor(Date.parse(now) / 1000) * 1000 + 1000;
  const guess = priorCronSlot(cron, bound, due);
  const slot = latestCronSlotFrom(cron, guess > due ? guess : due, now);
  const folded =
    slot > due
      ? Math.min(MAX_COUNTED_MISSED_SLOTS, 1 + cronSlotsBefore(cron, due, slot))
      : 0;
  return {
    next: nextCronSlot(cron, slot),
    slot,
    ...(folded === 0 ? {} : { missed: folded }),
  };
};

/**
 * Folds every interval slot from `due` through `now` into one fire at the
 * latest step, found without walking the steps; the next slot stays on the
 * start's grid when this one runs late.
 */
const intervalDueSlot = (
  slots: IntervalSlots,
  due: string,
  now: string,
): DueSlot => {
  const dueMs = Date.parse(due);
  const steps = Math.floor((Date.parse(now) - slots.startsAtMs) / slots.stepMs);
  const slotMs = Math.max(dueMs, slots.startsAtMs + steps * slots.stepMs);
  const folded = Math.min(
    MAX_COUNTED_MISSED_SLOTS,
    Math.floor((slotMs - dueMs) / slots.stepMs),
  );
  return {
    next: new Date(slotMs + slots.stepMs).toISOString(),
    slot: new Date(slotMs).toISOString(),
    ...(folded === 0 ? {} : { missed: folded }),
  };
};

/**
 * The one fire a due routine runs now, from its due slot through `now`: the
 * latest slot at or before `now`, with the earlier ones it folds in, and the
 * first slot after it. A once schedule runs its slot and has none after it.
 */
export const dueSlot = (slots: Slots, due: string, now: string): DueSlot => {
  switch (slots.kind) {
    case "cron":
      return cronDueSlot(slots.cron, due, now);
    case "interval":
      return intervalDueSlot(slots, due, now);
    case "once":
      return { slot: slots.at };
  }
};
