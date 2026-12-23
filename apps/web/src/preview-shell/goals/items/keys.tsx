"use client";

import { type RefObject, useEffect, useRef } from "react";

import { cn } from "@vllnt/ui";

import { TONE_TEXT } from "../../settings";
import type { GoalPriority } from "../model";
import { goalKeyOf, priorityOfDigit, takesKeys } from "../model";

/** A refusal in words, read out as it shows; nothing without one. */
export const Refusal = ({ text }: { readonly text?: string }) =>
  text === undefined || text === "" ? null : (
    <p
      className={cn(
        "text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)]",
        TONE_TEXT.broken,
      )}
      role="alert"
    >
      {text}
    </p>
  );

const focusedGoalIdOf = () =>
  document.activeElement instanceof HTMLElement
    ? document.activeElement.dataset.goalId
    : undefined;

/** What a key does to the focused task: accept or decline it, or set its priority. */
export type GoalKeyAct =
  "accept" | "decline" | { readonly priority: GoalPriority };

/** `S`: the focus moves to the first action the task allows (its legal changes of state). */
export const focusFirstAction = (root: Element | null | undefined) => {
  root?.querySelector<HTMLElement>("[data-goal-action]")?.focus();
};

/** A key press as `goalKeyOf` reads it; `field` says whether a field takes the keys itself. */
export const goalPressOf = (event: KeyboardEvent, field: boolean) =>
  goalKeyOf({
    altKey: event.altKey,
    ctrlKey: event.ctrlKey,
    key: event.key,
    metaKey: event.metaKey,
    typing: field,
  });

/**
 * Listens for the Tasks keys on the document while `handle` returns
 * whether it took the press. `P` then `1` to `4` reaches it as a priority;
 * any other key after `P` ends the chord. A taken press stops the frame's
 * own single keys (they skip a prevented press).
 */
export const useGoalKeys = (
  handle: (
    event: KeyboardEvent,
    press: { readonly priority?: GoalPriority },
  ) => boolean,
) => {
  const handleRef = useRef(handle);
  useEffect(() => {
    handleRef.current = handle;
  }, [handle]);
  useEffect(() => {
    let chord = false;
    const onKeyDown = (event: KeyboardEvent) => {
      const digit =
        chord &&
        !takesKeys(event.target) &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey;
      const priority = digit ? priorityOfDigit(event.key) : undefined;
      chord = false;
      const taken = handleRef.current(
        event,
        priority === undefined ? {} : { priority },
      );
      if (!taken) return;
      event.preventDefault();
      chord =
        priority === undefined &&
        goalPressOf(event, takesKeys(event.target)) === "priority";
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
    };
  }, []);
};

type PageKeys = {
  readonly listRef: RefObject<HTMLElement | null>;
  /** J or K from the focused task, or from none: the page moves over the view's order, rendered or not. */
  readonly onMove: (key: "next" | "previous", focused?: string) => void;
  readonly onTask: (goalId: string, act: GoalKeyAct) => void;
  readonly onView: () => void;
};

/** What the page does with a key on the focused task; false when it takes none. */
const taskKey = (
  key: ReturnType<typeof goalKeyOf>,
  goalId: string,
  onTask: PageKeys["onTask"],
) => {
  const item = document.activeElement;
  switch (key) {
    case "accept":
    case "decline":
      onTask(goalId, key);
      return true;
    case "edit":
    case "assign":
      if (item instanceof HTMLElement) item.click();
      return true;
    case "state":
      focusFirstAction(item?.closest("li:has([data-goal-action])"));
      return true;
    case "priority":
      return true;
    case "filters":
    case "new":
    case "next":
    case "open":
    case "previous":
    case "search":
    case "view":
    case undefined:
      return false;
  }
};

/**
 * The Tasks page keys over `listRef` (each item's link carries
 * `data-goal-id`): V cycles the view, C focuses the create line, F and /
 * the filters and search, J and K move the focus, Enter opens the focused
 * task (the link itself), E and A open it to edit or assign there, S
 * focuses its actions, Y and X accept or decline it, P then 1 to 4 set its
 * priority. No key fires while the person types or a drawer has the focus.
 */
export const useGoalKeyboard = ({
  listRef,
  onMove,
  onTask,
  onView,
}: PageKeys) => {
  const addRef = useRef<HTMLInputElement>(null);
  const filtersRef = useRef<HTMLDivElement>(null);
  useGoalKeys((event, { priority }) => {
    const field =
      takesKeys(event.target) ||
      (event.target instanceof Element &&
        event.target.closest("[role='dialog']") !== null);
    const key = goalPressOf(event, field);
    const list = listRef.current;
    const goalId = focusedGoalIdOf();
    if (priority !== undefined && goalId !== undefined) {
      onTask(goalId, { priority });
      return true;
    }
    if (key === undefined || key === "open" || list === null) return false;
    switch (key) {
      case "view":
        onView();
        break;

      case "new":
        addRef.current?.focus();
        break;

      case "filters":
      case "search":
        filtersRef.current
          ?.querySelector<HTMLElement>(key === "filters" ? "button" : "input")
          ?.focus();
        break;

      case "next":
      case "previous":
        onMove(key, goalId);
        break;

      case "accept":
      case "assign":
      case "decline":
      case "edit":
      case "priority":
      case "state":
        return goalId !== undefined && taskKey(key, goalId, onTask);
    }
    return true;
  });
  return { addRef, filtersRef };
};
