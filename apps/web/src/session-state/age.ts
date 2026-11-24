const SECOND = 1000;

/** The units of an age, largest first. */
const UNITS = [
  ["w", 7 * 24 * 60 * 60 * SECOND],
  ["d", 24 * 60 * 60 * SECOND],
  ["h", 60 * 60 * SECOND],
  ["m", 60 * SECOND],
] as const;

/**
 * How long ago an instant was, in the largest whole unit: `19m`, `1h`, `12h`,
 * `3d`, `2w`. Under a minute (or an instant ahead of `now`) reads `now`; a
 * value that is not an instant reads empty, so a row never shows a made-up age.
 * `now` is a clock reading in milliseconds, so the caller owns the clock.
 */
export const relativeAge = (instant: string, now: number): string => {
  const then = Date.parse(instant);
  if (Number.isNaN(then)) return "";
  const elapsed = now - then;
  const unit = UNITS.find(([, size]) => elapsed >= size);
  return unit === undefined
    ? "now"
    : `${String(Math.floor(elapsed / unit[1]))}${unit[0]}`;
};
