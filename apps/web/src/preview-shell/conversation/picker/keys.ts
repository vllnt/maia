import { type FieldPress, pickerColumnOf } from "./field-keys";

/** The picker's three columns, left to right. */
export type PanelColumn = "effort" | "harness" | "model";

const ORDER: readonly PanelColumn[] = ["harness", "model", "effort"];

/** The row the keys stand on: a column and a row in it. */
export type PanelCursor = {
  readonly column: PanelColumn;
  readonly index: number;
};

/** What a column offers the keys: which rows the person can pick, and the checked one (-1 for none). */
export type ColumnRows = {
  readonly checked: number;
  readonly enabled: readonly boolean[];
};

export type PanelRows = Readonly<Record<PanelColumn, ColumnRows>>;

/** A key press as the panel reads it. */
export type PanelPress = FieldPress & { readonly key: string };

/** What a key does in the panel: move the cursor, pick a row, or close. */
export type PanelKey =
  | { readonly cursor: PanelCursor; readonly kind: "move" }
  | { readonly cursor: PanelCursor; readonly kind: "pick" }
  | { readonly kind: "close" };

/** Where the keys land in a column: its checked row when the person can pick it, else the first they can. */
export const startOf = ({ checked, enabled }: ColumnRows): number =>
  enabled[checked] === true ? checked : enabled.indexOf(true);

/** The next row the person can pick after `from`, `step` rows at a time, wrapping round; -1 for none. */
const stepFrom = (enabled: readonly boolean[], from: number, step: number) => {
  const count = enabled.length;
  const next = Array.from(
    { length: count },
    (_, moved) => (((from + step * (moved + 1)) % count) + count) % count,
  ).find((index) => enabled[index] === true);
  return next ?? -1;
};

/** The column beside this one with a row to pick, `step` to the right or left; none at either end. */
const besideOf = (
  rows: PanelRows,
  column: PanelColumn,
  step: number,
): PanelCursor | undefined => {
  const at = ORDER.indexOf(column);
  const ahead =
    step > 0 ? ORDER.slice(at + 1) : ORDER.slice(0, at).toReversed();
  const next = ahead.find((each) => startOf(rows[each]) !== -1);
  return next === undefined
    ? undefined
    : { column: next, index: startOf(rows[next]) };
};

/** Left and Right move one column that way. */
const SIDE_STEPS: ReadonlyMap<string, number> = new Map([
  ["ArrowLeft", -1],
  ["ArrowRight", 1],
]);

const move = (cursor: PanelCursor): PanelKey => ({ cursor, kind: "move" });

/** Mod with a digit picks the model in that place: ⌘1 the first. */
const digitPick = (
  press: PanelPress,
  rows: PanelRows,
): PanelKey | undefined => {
  if (!(press.metaKey || press.ctrlKey) || press.altKey) return undefined;
  const place = /^Digit([1-9])$/u.exec(press.code)?.[1];
  if (place === undefined) return undefined;
  const index = Number(place) - 1;
  return rows.model.enabled[index] === true
    ? { cursor: { column: "model", index }, kind: "pick" }
    : undefined;
};

/** Alt M and Alt E move to the model and effort columns. */
const chordMove = (
  press: PanelPress,
  rows: PanelRows,
): PanelKey | undefined => {
  const column = pickerColumnOf(press);
  if (column === undefined) return undefined;
  const index = startOf(rows[column]);
  return index === -1 ? undefined : move({ column, index });
};

/** One key press in the panel, with the cursor and rows it acts on. */
export type PanelInput = {
  readonly cursor: PanelCursor;
  /** The press came from the search field, whose text keeps Left, Right, Home, End and Space. */
  readonly inText: boolean;
  readonly press: PanelPress;
  readonly rows: PanelRows;
};

/** The arrows, Home and End within a column, and Left and Right between columns. */
const arrowMove = ({
  cursor,
  inText,
  press,
  rows,
}: PanelInput): PanelKey | undefined => {
  const { enabled } = rows[cursor.column];
  const within = (index: number) =>
    index === -1 ? undefined : move({ column: cursor.column, index });
  if (press.key === "ArrowDown")
    return within(stepFrom(enabled, cursor.index, 1));
  if (press.key === "ArrowUp")
    return within(stepFrom(enabled, cursor.index, -1));
  if (inText) return undefined;
  if (press.key === "Home") return within(enabled.indexOf(true));
  if (press.key === "End") return within(enabled.lastIndexOf(true));
  const step = SIDE_STEPS.get(press.key);
  if (step === undefined) return undefined;
  const beside = besideOf(rows, cursor.column, step);
  return beside === undefined ? undefined : move(beside);
};

/**
 * What one key press does in the picker panel: Mod+1 to 9 picks a model,
 * Alt M or Alt E moves to its column, the arrows move within a column and
 * (outside the search field) Left and Right between columns, Enter or Space
 * picks the row under the cursor, and Escape closes. The browser moves Tab
 * between the columns, so the panel leaves Tab alone. None for any other
 * press.
 */
export const panelKeyOf = (input: PanelInput): PanelKey | undefined => {
  const { cursor, inText, press, rows } = input;
  if (press.key === "Escape") return { kind: "close" };
  const quick = digitPick(press, rows) ?? chordMove(press, rows);
  if (quick !== undefined) return quick;
  if (press.altKey || press.ctrlKey || press.metaKey) return undefined;
  if (press.key === "Enter" || (press.key === " " && !inText))
    return rows[cursor.column].enabled[cursor.index] === true
      ? { cursor, kind: "pick" }
      : undefined;
  return arrowMove(input);
};
