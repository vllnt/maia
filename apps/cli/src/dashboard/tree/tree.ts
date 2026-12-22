import type { ScreenSize } from "../terminal/index.js";

import { type Draw, makeDraw, type Width } from "./draw.js";
import { codeStyle, type Row, type TreeInput, treeRows } from "./model.js";
import { statusBar } from "./status-bar.js";

export type TreeOptions = {
  /** False is the `NO_COLOR` path: the lines hold no escape codes. */
  readonly color: boolean;
  readonly width: Width;
};

const MINIMUM: ScreenSize = { columns: 80, rows: 24 };
/**
 * After NAME, in order: label and width, the gap included. The Tree draws
 * the plan's ACCT 8 and AGE 4 as 9 and 3: an AGE never exceeds 3 characters,
 * so the first of its 4 columns is the gap after ACCT.
 */
const COLUMNS = [
  ["HARN", 7],
  ["MODEL", 16],
  ["EFF", 8],
  ["NODE", 6],
  ["ACCT", 9],
] as const;
/** Everything but NAME: STATE 6, the columns above 46, AGE 3. */
const GRID_WIDTH = 55;
const AGE_COLUMNS = 3;
/** The status bar and the column header. */
const BAND_ROWS = 2;

/** The message for a terminal below the 80x24 grid; `undefined` when it fits. */
export const tooSmall = ({ columns, rows }: ScreenSize): string | undefined =>
  columns < MINIMUM.columns || rows < MINIMUM.rows
    ? `Maia dashboard needs ${String(MINIMUM.columns)}x${String(MINIMUM.rows)} or more; this one is ${String(columns)}x${String(rows)}.`
    : undefined;

/** Time since the record changed, in at most 3 characters and no seconds. */
const ageOf = (at: string, now: number): string => {
  const minutes = Math.max(0, Math.floor((now - Date.parse(at)) / 60_000));
  if (Number.isNaN(minutes)) return "-";
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  if (minutes < 1) return "<1m";
  if (hours < 1) return `${String(minutes)}m`;
  if (days < 1) return `${String(hours)}h`;
  if (days < 100) return `${String(days)}d`;
  if (days < 365) return `${String(Math.floor(days / 7))}w`;
  return `${String(Math.min(99, Math.floor(days / 365)))}y`;
};

const grid = (draw: Draw, texts: readonly string[]): string =>
  COLUMNS.map(([, size], index) => draw.column(texts[index] ?? "", size)).join(
    "",
  );

const rowLine = (draw: Draw, now: number, row: Row): string =>
  draw.line([
    [
      draw.column(
        `${"  ".repeat(row.depth)}${row.name}`,
        draw.columns - GRID_WIDTH,
      ),
    ],
    [row.code.padEnd(4), codeStyle(row.code)],
    [`${row.marker ? "?" : " "} `],
    [grid(draw, row.cells)],
    [ageOf(row.at, now).padStart(AGE_COLUMNS)],
  ]);

const headerLine = (draw: Draw): string =>
  draw.line([
    [draw.column("NAME", draw.columns - GRID_WIDTH)],
    ["STATE "],
    [
      grid(
        draw,
        COLUMNS.map(([label]) => label),
      ),
    ],
    ["AGE".padStart(AGE_COLUMNS)],
  ]);

/**
 * The Tree of `maia dashboard`: a status bar, the column header, then
 * Workspaces, Projects, Routines and Sessions, worst first. No line is wider
 * than `size.columns` and there are at most `size.rows`; a cut Tree ends in a
 * line that counts the rows it left out. A terminal below 80x24 gets one line
 * naming the size it needs. Node text passes `cell()`, and `options.width`
 * (pi-tui's `visibleWidth`) measures every line.
 */
export const renderTree = (
  input: TreeInput,
  size: ScreenSize,
  { color, width }: TreeOptions,
): readonly string[] => {
  const draw = makeDraw({ color, columns: size.columns, width });
  const small = tooSmall(size);
  if (small !== undefined) return [draw.line([[small]])];
  const rows = treeRows(input);
  const room = size.rows - BAND_ROWS;
  const shown = rows.slice(0, rows.length > room ? room - 1 : room);
  const empty = input.state.partial
    ? "No Workspace read yet."
    : "No Workspace yet. Add one: maia container create --input-stdin --dry-run";
  return [
    draw.line(statusBar(input, rows, draw)),
    headerLine(draw),
    ...(rows.length === 0
      ? [draw.line([[empty]])]
      : shown.map((row) => rowLine(draw, input.now, row))),
    ...(shown.length < rows.length
      ? [draw.line([[`... ${String(rows.length - shown.length)} more rows`]])]
      : []),
  ];
};
