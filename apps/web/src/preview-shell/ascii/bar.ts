const FULL = "█";
const EMPTY = "░";

const clamp = (ratio: number): number => {
  if (Number.isNaN(ratio)) return 0;
  return Math.min(1, Math.max(0, ratio));
};

/**
 * A text meter such as `███░░░░░░░` for a ratio between 0 and 1, `width`
 * cells wide. The meter clamps ratios out of range and reads NaN as 0.
 */
export const asciiBar = (ratio: number, width = 10): string => {
  const cells = Math.max(0, Math.floor(width));
  const filled = Math.round(clamp(ratio) * cells);
  return FULL.repeat(filled) + EMPTY.repeat(cells - filled);
};
