/**
 * The Tasks keys, as pure functions: one table from a key to a command,
 * read by the page and by a task's drawer, so the two never drift.
 */

import { isTextField } from "../../frame";

import { GOAL_PRIORITIES, type GoalPriority } from "./model";

export type GoalKey =
  | "accept"
  | "assign"
  | "decline"
  | "edit"
  | "filters"
  | "new"
  | "next"
  | "open"
  | "previous"
  | "priority"
  | "search"
  | "state"
  | "view";

const KEYS: Readonly<Record<string, GoalKey>> = {
  "/": "search",
  a: "assign",
  c: "new",
  e: "edit",
  enter: "open",
  f: "filters",
  j: "next",
  k: "previous",
  p: "priority",
  s: "state",
  v: "view",
  x: "decline",
  y: "accept",
};

/**
 * The task command of a key press; undefined while the person types in a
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
  typing || altKey || ctrlKey || metaKey ? undefined : KEYS[key.toLowerCase()];

/** The priority `P` then `1` to `4` sets: urgent, high, normal, low. */
export const priorityOfDigit = (key: string): GoalPriority | undefined =>
  GOAL_PRIORITIES[Number(key) - 1];

/** Whether a key press lands in a field (the frame's `isTextField`), or a list box or menu, that takes the keys itself. */
export const takesKeys = (target: EventTarget | null) =>
  isTextField(target) ||
  (target instanceof Element &&
    target.closest("[role='listbox'],[role='menu']") !== null);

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
