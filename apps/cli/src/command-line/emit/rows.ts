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

const replaceControls = (value: string, kept: string): string =>
  Array.from(value, (character) =>
    !kept.includes(character) && isTerminalControl(character) ? "�" : character,
  ).join("");

/**
 * One cell or line a terminal shows as text: a replacement mark stands in for
 * each control character, line breaks and tabs included, so text a host or a
 * peer chose never starts a line or a cell of its own.
 */
export const cell = (value: string): string => replaceControls(value, "");

/** Text with line breaks, such as a patch or a reply: it keeps its tabs and line breaks and swaps every other control for a replacement mark. */
export const block = (value: string): string => replaceControls(value, "\t\n");

/** `key=value,...`, or `-` for a record with no labels. */
export const labelCells = (
  labels: Readonly<Record<string, string>> | undefined,
): string =>
  labels === undefined
    ? "-"
    : Object.entries(labels)
        .map(([key, value]) => `${key}=${value}`)
        .join(",");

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

/** One object as aligned `label: value` lines; a field with no value prints nothing. */
export const fields = (
  entries: readonly (readonly [label: string, value: string | undefined])[],
): string => {
  const shown = entries.flatMap(([label, value]) =>
    value === undefined ? [] : [[`${label}:`, cell(value)] as const],
  );
  const width = Math.max(...shown.map(([label]) => label.length)) + 1;
  return shown
    .map(([label, value]) => `${label.padEnd(width)}${value}\n`)
    .join("");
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

/** A prune removed events after the caller's cursor: say where history now starts. */
export const withPrunedHistory = (text: string, oldest?: string): string =>
  oldest === undefined
    ? text
    : `earlier history pruned; oldest retained cursor ${oldest}\n${text}`;

/** A page, then where the next one starts when there is one. */
export const withNextPage = (text: string, nextCursor?: string): string =>
  nextCursor === undefined ? text : `${text}next: --after ${nextCursor}\n`;
