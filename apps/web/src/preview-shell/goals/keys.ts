/** The goal list's keys: J and K move, Enter opens, S starts the goal, N adds a new one. */

export type GoalKey = "new" | "next" | "open" | "previous" | "start";

const commandOf = (key: string): GoalKey | undefined => {
  if (key === "Enter") return "open";
  switch (key.toLowerCase()) {
    case "j":
      return "next";
    case "k":
      return "previous";
    case "n":
      return "new";
    case "s":
      return "start";
    default:
      return undefined;
  }
};

/**
 * The goal command of a key press; undefined while the person types in a
 * field or holds a modifier, so the keys never steal text or shortcuts.
 */
export const goalKeyOf = ({
  altKey,
  ctrlKey,
  key,
  metaKey,
  typing,
}: {
  readonly altKey: boolean;
  readonly ctrlKey: boolean;
  readonly key: string;
  readonly metaKey: boolean;
  readonly typing: boolean;
}): GoalKey | undefined =>
  typing || altKey || ctrlKey || metaKey ? undefined : commandOf(key);

/** The goal J or K moves the focus to: clamped to the list, the first one when the focus sits elsewhere. */
export const movedFocusOf = (
  ids: readonly string[],
  focused: string | undefined,
  key: "next" | "previous",
): string | undefined => {
  if (ids.length === 0) return undefined;
  const index = focused === undefined ? -1 : ids.indexOf(focused);
  if (index === -1) return ids[0];
  const next = key === "next" ? index + 1 : index - 1;
  return ids[Math.min(ids.length - 1, Math.max(0, next))];
};
