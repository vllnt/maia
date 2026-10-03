const FORMAT_CHARACTER = /^\p{Cf}$/u;
const JOINERS: ReadonlySet<number> = new Set([8204, 8205]);

/**
 * The protocol's `isControlCharacter`, kept off the startup path: terminal
 * controls, line and paragraph separators and invisible format characters
 * such as bidirectional overrides, except the zero-width joiners. A test
 * holds the two equal.
 */
export const isTerminalControl = (character: string): boolean => {
  const point = character.codePointAt(0) ?? 0;
  return (
    point <= 31 ||
    (point >= 127 && point <= 159) ||
    point === 8232 ||
    point === 8233 ||
    (FORMAT_CHARACTER.test(character) && !JOINERS.has(point))
  );
};

/** One table cell a terminal shows as text: a replacement mark stands in for each control character. */
export const cell = (value: string): string =>
  Array.from(value, (character) =>
    isTerminalControl(character) ? "�" : character,
  ).join("");

/** One row: tab-separated cells. */
export const tab = (values: readonly unknown[]): string => values.join("\t");

/** Rows as aligned columns: two spaces between them, no borders. */
const align = (rows: readonly (readonly string[])[]): string => {
  const widths = rows.reduce<readonly number[]>(
    (sizes, row) =>
      row.map((value, index) => Math.max(sizes[index] ?? 0, value.length)),
    [],
  );
  return `${rows
    .map((row) =>
      row
        .map((value, index) =>
          index === row.length - 1 ? value : value.padEnd(widths[index] ?? 0),
        )
        .join("  ")
        .trimEnd(),
    )
    .join("\n")}\n`;
};

/** A list's header row and the message that stands for none. */
export type CliTable = {
  readonly empty: string;
  readonly headers: readonly string[];
};

/**
 * A list as a person reads it: with a table, a header row then one row per
 * item, its tab-separated cells aligned without borders; otherwise one line
 * per item. The `empty` message stands for none, so a person never reads a
 * blank result as a failure.
 */
export const formatRows = <TValue>(
  items: readonly TValue[],
  format: (value: TValue) => string,
  text?: CliTable | string,
): string => {
  const empty = typeof text === "object" ? text.empty : text;
  if (items.length === 0) return empty === undefined ? "" : `${empty}\n`;
  const lines = items.map(format);
  return typeof text === "object"
    ? align([text.headers, ...lines.map((line) => line.split("\t"))])
    : `${lines.join("\n")}\n`;
};

/** A page, then where the next one starts when there is one. */
export const withNextPage = (text: string, nextCursor?: string): string =>
  nextCursor === undefined ? text : `${text}next: --after ${nextCursor}\n`;
