/** A person's snooze choices for a Session, on their own clock. */

import { snoozeUntilOf } from "../inbox";

/** One snooze choice: its words and the exact time it wakes the Session. */
export type SnoozeChoice = {
  readonly label: string;
  /** ISO time. */
  readonly until: string;
};

/** The hour a "Tonight" snooze wakes at, on the person's own clock. */
const TONIGHT_HOUR = 19;

const HOUR = 3_600_000;

/**
 * The quick snooze choices from `now` (ISO): 1 hour, Tonight at 19:00 while
 * that is more than an hour off, and Tomorrow at 9:00.
 */
export const snoozeChoicesOf = (now: string): readonly SnoozeChoice[] => {
  const at = Date.parse(now);
  const tonight = new Date(at);
  tonight.setHours(TONIGHT_HOUR, 0, 0, 0);
  return [
    { label: "1 hour", until: new Date(at + HOUR).toISOString() },
    ...(tonight.getTime() - at > HOUR
      ? [{ label: "Tonight", until: tonight.toISOString() }]
      : []),
    { label: "Tomorrow", until: snoozeUntilOf(now) },
  ];
};

/** The time a custom snooze field names (`datetime-local`, the person's clock), as ISO; none when empty or not after `now`. */
export const customUntilOf = (
  value: string,
  now: string,
): string | undefined => {
  const at = new Date(value).getTime();
  return Number.isNaN(at) || at <= Date.parse(now)
    ? undefined
    : new Date(at).toISOString();
};

/** The field's first value: an hour after `now`, on the person's clock, to the minute. */
export const customStartOf = (now: string): string => {
  const at = new Date(Date.parse(now) + HOUR);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${String(at.getFullYear())}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}T${pad(at.getHours())}:${pad(at.getMinutes())}`;
};

/** When a snooze ends, in the person's words: `Tue 9:00 AM`. */
export const wakeWordsOf = (until: string): string =>
  new Date(until).toLocaleString(undefined, {
    hour: "numeric",
    minute: "2-digit",
    weekday: "short",
  });
