import type { AnswerOption } from "../../..";

/** What the person answered: one of the options, or their own words. */
export type Answer =
  | {
      readonly kind: "option";
      readonly optionId: string;
      readonly text: string;
    }
  | { readonly kind: "text"; readonly text: string };

const DIGIT = /^[1-9]$/u;

/** The options with the recommended one first; the rest keep their order. */
export const orderedOptions = (
  options: readonly AnswerOption[],
  recommended?: string,
): readonly AnswerOption[] => {
  const first = options.find(({ id }) => id === recommended);
  return first === undefined
    ? options
    : [first, ...options.filter((option) => option !== first)];
};

/** The row a number key picks: "1" is the first row, up to "9"; none for another key or a row that does not exist. */
export const rowOfKey = (key: string, rows: number): number | undefined => {
  if (!DIGIT.test(key)) return undefined;
  const row = Number(key) - 1;
  return row < rows ? row : undefined;
};

/**
 * The answer a selection gives. Rows `0` to `options.length - 1` are the
 * options; the row after them is the person's own words, which need text.
 */
export const answerOf = (
  options: readonly AnswerOption[],
  row: number | undefined,
  free: string,
): Answer | undefined => {
  if (row === undefined) return undefined;
  const option = options[row];
  if (option !== undefined)
    return { kind: "option", optionId: option.id, text: option.label };
  const text = free.trim();
  return row === options.length && text !== ""
    ? { kind: "text", text }
    : undefined;
};
