const UTC_INSTANT = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})[\d:.]*Z$/u;

/**
 * An instant as a person reads it, in UTC and to the minute:
 * `2026-11-24T15:03:22.123Z` is `2026-11-24 15:03 UTC`. A string that is not
 * a UTC instant stays as the Node gave it.
 */
export const formatInstant = (instant: string): string => {
  const [, day, time] = UTC_INSTANT.exec(instant) ?? [];
  return day === undefined || time === undefined
    ? instant
    : `${day} ${time} UTC`;
};
