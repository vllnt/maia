import {
  findEventKind,
  MIN_ROUTINE_INTERVAL_MINUTES,
  type RoutineCronSchedule,
  type RoutineSchedule,
} from "@maiaos/protocol";
import { Cron, Result } from "effect";

import { makeNodeRuntimeError } from "../runtime/errors/index.js";

/** A catch-up fire reports at most this number of folded slots, so the count stays cheap. */
const MAX_COUNTED_MISSED_SLOTS = 1000;
const MINUTES_PER_DAY = 1440;

/**
 * The cron schedule's parsed form; an unknown expression or time zone fails
 * closed, and so does an event schedule, which has no slots.
 */
export const parseSchedule = (schedule: RoutineSchedule): Cron.Cron => {
  if ("event" in schedule)
    throw makeNodeRuntimeError(
      "routine_schedule_invalid",
      "An event routine has no cron slots.",
    );
  return Result.getOrThrowWith(
    Cron.parse(schedule.expression, schedule.timezone),
    (error) =>
      makeNodeRuntimeError(
        "routine_schedule_invalid",
        `The routine schedule is invalid: ${error.message}.`,
      ),
  );
};

/** `Cron` stores a wildcard field as an empty set. */
const allowed = (values: ReadonlySet<number>, count: number): number[] =>
  values.size === 0
    ? Array.from({ length: count }, (_, index) => index)
    : [...values];

/**
 * The shortest gap, in minutes, between two fires. Every matching day repeats
 * the same times of day, so the gaps are those between sorted times and from
 * the last time of a day to the first of the next.
 */
const shortestGapMinutes = (cron: Cron.Cron): number => {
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

/** Parses the schedule and refuses one that fires faster than the shortest allowed interval. */
export const validateSchedule = (schedule: RoutineCronSchedule): Cron.Cron => {
  const cron = parseSchedule(schedule);
  const gap = shortestGapMinutes(cron);
  if (gap < MIN_ROUTINE_INTERVAL_MINUTES)
    throw makeNodeRuntimeError(
      "routine_interval_too_short",
      `The routine fires every ${String(gap)} minutes; the minimum interval is ${String(MIN_ROUTINE_INTERVAL_MINUTES)} minutes.`,
    );
  return cron;
};

/**
 * The first fire strictly after `after`. A local time the clock repeats fires
 * once, at its first pass, so `Cron.next` from inside the repeated hour returns
 * a first-pass instant before `after`; the search goes on from there until a
 * slot lies after `after`. Slots move forward in UTC and never back.
 */
export const nextSlot = (cron: Cron.Cron, after: string): string => {
  const firstPass = (from: string): string => {
    const slot = Cron.next(cron, from).toISOString();
    return slot > after ? slot : firstPass(slot);
  };
  return firstPass(after);
};

/** The next `count` fires after `after`, in order. */
export const nextSlots = (
  cron: Cron.Cron,
  after: string,
  count: number,
): readonly string[] => {
  if (count <= 0) return [];
  const slot = nextSlot(cron, after);
  return [slot, ...nextSlots(cron, slot, count - 1)];
};

/**
 * Admits a schedule a person proposes and lists its first `count` slots after
 * `after`: a cron schedule no faster than the shortest allowed interval gives
 * its slots; an event schedule needs a kind the registry names and has no slots.
 */
export const admitSchedule = (
  schedule: RoutineSchedule,
  after: string,
  count: number,
): readonly string[] => {
  if (!("event" in schedule))
    return nextSlots(validateSchedule(schedule), after, count);
  if (findEventKind(schedule.event) === undefined)
    throw makeNodeRuntimeError(
      "routine_event_unknown",
      `The event kind ${schedule.event} is not registered.`,
    );
  return [];
};

/** Counts the slots after `from` and before `until`, up to the bound. */
const slotsBefore = (cron: Cron.Cron, from: string, until: string): number => {
  const count = (after: string, counted: number): number => {
    if (counted >= MAX_COUNTED_MISSED_SLOTS) return counted;
    const slot = nextSlot(cron, after);
    return slot < until ? count(slot, counted + 1) : counted;
  };
  return count(from, 0);
};

export type DueSlot = {
  /** The earlier slots this fire folds in; absent for an on-time fire. */
  readonly missed?: number;
  /** The first slot after `now`. */
  readonly next: string;
  /** The latest slot at or before `now`: the one fire to run. */
  readonly slot: string;
};

/** The last slot at or before `now`, walking forward from `from`, itself a slot. */
const latestSlotFrom = (cron: Cron.Cron, from: string, now: string): string => {
  const following = nextSlot(cron, from);
  return following > now ? from : latestSlotFrom(cron, following, now);
};

/**
 * Folds every slot from `due` through `now` into one fire at the latest slot.
 * `Cron.prev` ignores milliseconds, so the bound one second past `now`
 * keeps a slot at `now` and never a later one. It also lands on a first-pass
 * instant before the true latest slot inside a repeated hour, so the walk
 * forward from it, and never from before `due`, settles the slot.
 */
export const dueSlot = (cron: Cron.Cron, due: string, now: string): DueSlot => {
  const bound = new Date(Math.floor(Date.parse(now) / 1000) * 1000 + 1000);
  const guess = Cron.prev(cron, bound).toISOString();
  const slot = latestSlotFrom(cron, guess > due ? guess : due, now);
  const folded =
    slot > due
      ? Math.min(MAX_COUNTED_MISSED_SLOTS, 1 + slotsBefore(cron, due, slot))
      : 0;
  return {
    next: nextSlot(cron, slot),
    slot,
    ...(folded === 0 ? {} : { missed: folded }),
  };
};
