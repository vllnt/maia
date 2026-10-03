const isTerminalControl = (character: string): boolean => {
  const point = character.codePointAt(0);
  return (
    point !== undefined &&
    (point <= 31 ||
      (point >= 127 && point <= 159) ||
      point === 8232 ||
      point === 8233)
  );
};

/** One table cell a terminal shows as text: a replacement mark stands in for each control character. */
export const cell = (value: string): string =>
  Array.from(value, (character) =>
    isTerminalControl(character) ? "�" : character,
  ).join("");

/** One row: tab-separated cells. */
export const tab = (values: readonly unknown[]): string => values.join("\t");

/**
 * One line per item, or the `empty` message when there is none, so a person
 * never reads a blank result as a failure.
 */
export const formatRows = <TValue>(
  items: readonly TValue[],
  format: (value: TValue) => string,
  empty?: string,
): string => {
  if (items.length === 0) return empty === undefined ? "" : `${empty}\n`;
  return `${items.map(format).join("\n")}\n`;
};
