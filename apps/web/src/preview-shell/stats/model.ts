/** One figure of the tile row: a label, its value as text, and a line under it. */
export type StatTile = {
  readonly detail?: string;
  readonly label: string;
  readonly value: string;
};

/** One day of the chart: its value, the label under it and the readout it shows when hovered or focused. */
export type DayBar = {
  readonly date: string;
  /** Short date: `23 Nov`. */
  readonly label: string;
  readonly readout: string;
  readonly value: number;
};

/** One line of a breakdown table: a name, its cells as text, and its share of the table's measure. */
export type BreakdownLine = {
  readonly cells: readonly string[];
  readonly key: string;
  readonly name: string;
  /** Between 0 and 1. */
  readonly share: number;
};

/** A breakdown table: the dimension it groups by, its column headings and lines. */
export type Breakdown = {
  readonly columns: readonly string[];
  /** Said under the table when it holds no line. */
  readonly empty: string;
  readonly id: string;
  /** The heading of the name column: `Model`, `Tool`. */
  readonly keyLabel: string;
  readonly lines: readonly BreakdownLine[];
  readonly title: string;
};

/** A time window the panel offers. */
export type StatsWindow = { readonly id: string; readonly label: string };

/** What a usage panel shows: tiles, a day chart, breakdowns, and where the figures come from. */
export type StatsView = {
  readonly breakdowns: readonly Breakdown[];
  /** Absent when the window has no days to draw (every turn, any date). */
  readonly days?: {
    readonly bars: readonly DayBar[];
    readonly caption: string;
    readonly title: string;
  };
  /** Said when the figures are a floor: a read stopped at its bound. */
  readonly floor?: string;
  /** Where the figures come from, and the instant of the read. */
  readonly source: string;
  readonly tiles: readonly StatTile[];
};

/** A level the Node gives no figures for yet: what it lacks, in a person's words. */
export type StatsGap = {
  readonly body: string;
  readonly title: string;
};
