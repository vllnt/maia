/**
 * Home's keys: j and k (or the arrows) move, Enter opens, x selects,
 * N or Mod+Enter starts a new Session, Escape clears the selection. One pure
 * map from a key press, so the page and its test share it. Shift+N stays
 * the frame's ("New Session in another Project").
 */
export type HomeKey =
  "clear" | "first" | "last" | "new" | "next" | "open" | "previous" | "select";

export type HomePress = {
  readonly altKey: boolean;
  readonly ctrlKey: boolean;
  /** Focus is in a field that takes text: the field keeps its keys. */
  readonly inTextField: boolean;
  readonly key: string;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
};

const PLAIN: ReadonlyMap<string, HomeKey> = new Map([
  ["ArrowDown", "next"],
  ["ArrowUp", "previous"],
  ["End", "last"],
  ["Enter", "open"],
  ["Escape", "clear"],
  ["Home", "first"],
  ["j", "next"],
  ["k", "previous"],
  ["n", "new"],
  ["x", "select"],
]);

/** The Home action of a key press; none lets it through. */
export const homeKeyOf = (press: HomePress): HomeKey | undefined => {
  if (press.inTextField || press.altKey) return undefined;
  const key = press.key.length === 1 ? press.key.toLowerCase() : press.key;
  if (press.metaKey || press.ctrlKey)
    return key === "Enter" && !press.shiftKey ? "new" : undefined;
  if (press.shiftKey) return undefined;
  return PLAIN.get(key);
};

/** The row a move lands on among `count` rows from `current` (-1: none yet); it stops at either end. */
export const movedTo = (
  key: Extract<HomeKey, "first" | "last" | "next" | "previous">,
  count: number,
  current: number,
): number => {
  if (count === 0) return -1;
  switch (key) {
    case "first":
      return 0;
    case "last":
      return count - 1;
    case "next":
      return Math.min(current + 1, count - 1);
    case "previous":
      return Math.max(current - 1, 0);
  }
};
