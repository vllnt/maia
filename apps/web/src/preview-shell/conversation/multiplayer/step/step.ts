import { moveActive } from "../../../people";

/** The part of a key event that the mention menu reads. */
export type MentionPress = {
  readonly isComposing: boolean;
  readonly key: string;
  readonly shiftKey: boolean;
};

/** What a key does to an open mention menu: move the highlight, pick the row or close it. */
export type MentionStep =
  | { readonly kind: "dismiss" }
  | { readonly kind: "move"; readonly row: number }
  | { readonly kind: "pick" };

/** How far an arrow key moves the highlight; any other key moves nothing. */
const deltaOf = (key: string): number | undefined => {
  if (key === "ArrowDown") return 1;
  return key === "ArrowUp" ? -1 : undefined;
};

/**
 * The step a key asks for, or `undefined` when the field keeps the key.
 * Arrows wrap at both ends, Enter or Tab picks the highlighted row, Escape
 * closes the menu. Shift+Enter and a key during IME composition stay with
 * the field, and so do all keys while no row matches.
 */
export const mentionStepOf = (
  press: MentionPress,
  length: number,
  row: number,
): MentionStep | undefined => {
  if (press.isComposing) return undefined;
  if (press.key === "Escape") return { kind: "dismiss" };
  if (length === 0) return undefined;
  const delta = deltaOf(press.key);
  if (delta !== undefined)
    return { kind: "move", row: moveActive(row, delta, length) };
  if (press.key === "Tab" || (press.key === "Enter" && !press.shiftKey))
    return { kind: "pick" };
  return undefined;
};
