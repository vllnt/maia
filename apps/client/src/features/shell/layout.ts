/**
 * The three page densities, taken from the Pencil core frames: `wide` is
 * the 1600×960 desktop and the 1376×1032 landscape tablet, with the list
 * and its statistics side by side; `medium` the 1032×1376 portrait tablet,
 * one column with the statistics in a row above; `compact` the 390×844
 * phone, one column with two statistics per row.
 */
export type Density = "compact" | "medium" | "wide";

/** Narrowest width that keeps the list and its side panel side by side. */
export const WIDE_MIN_WIDTH = 1200;
/** Narrowest width that keeps four statistics in one row. */
export const MEDIUM_MIN_WIDTH = 640;

export const densityFor = (width: number): Density => {
  if (width >= WIDE_MIN_WIDTH) return "wide";
  return width >= MEDIUM_MIN_WIDTH ? "medium" : "compact";
};

/** The page gutter each density uses, as a spacing-scale key. */
export const gutterFor = (density: Density): "space4" | "space6" =>
  density === "compact" ? "space4" : "space6";

/** The design's content columns: the list and the side panel beside it. */
export const COLUMNS = {
  aside: 584,
  /** A detail with its side panel: two side-panel columns and their gap. */
  detail: 1192,
  main: 944,
  /** The widest a page grows; wider windows center it. */
  page: 1552,
  /** The list beside a selected detail. */
  split: 350,
} as const;
