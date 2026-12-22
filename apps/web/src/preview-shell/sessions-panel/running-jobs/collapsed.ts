"use client";

import { useState, useSyncExternalStore } from "react";

import { readKey, runInBrowser, writeKey } from "../../../browser-store";

/**
 * The Sessions groups a person folded, by group id (`needs-you`, `done`, an
 * Agent's id), one per line, kept in this browser alone: a preference of
 * this person on this device, never Node state. Every group starts open but
 * ARCHIVED and SNOOZED, which start folded; a stored `!archived` names it
 * opened.
 */
export const COLLAPSED_GROUPS_KEY = "maia.sessions.collapsed";

/** The groups that start folded. */
const FOLDED_FIRST: readonly string[] = ["archived", "snoozed"];

/** The line that names a group which starts folded as opened. */
const opened = (id: string) => `!${id}`;

const linesOf = (stored: string) =>
  stored.split("\n").filter((id) => id !== "");

/** The folded group ids a stored value names. */
export const collapsedIdsOf = (stored: string): ReadonlySet<string> => {
  const lines = linesOf(stored);
  return new Set([
    ...lines.filter((line) => !line.startsWith("!")),
    ...FOLDED_FIRST.filter((id) => !lines.includes(opened(id))),
  ]);
};

/** The stored value after one heading press: folds an open group, opens a folded one. */
export const toggledOf = (stored: string, id: string): string => {
  const line = FOLDED_FIRST.includes(id) ? opened(id) : id;
  const lines = linesOf(stored);
  return (
    lines.includes(line)
      ? lines.filter((each) => each !== line)
      : [...lines, line]
  ).join("\n");
};

const listeners = new Set<() => void>();

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

const readStored = () => runInBrowser(readKey(COLLAPSED_GROUPS_KEY)) ?? "";

/** The server stores nothing, so its first render shows every group open. */
const serverSnapshot = () => "";

/**
 * The groups this browser keeps folded, and the press that folds or opens
 * one. Every list on the page reads the stored value, so two lists stay in
 * step; where the browser keeps nothing, the list keeps its own presses.
 */
export const useCollapsedGroups = () => {
  const stored = useSyncExternalStore(subscribe, readStored, serverSnapshot);
  const [pressed, setPressed] = useState<string>();
  const current = pressed ?? stored;
  return {
    collapsed: collapsedIdsOf(current),
    toggle: (id: string) => {
      const next = toggledOf(current, id);
      runInBrowser(writeKey(COLLAPSED_GROUPS_KEY, next));
      setPressed(readStored() === next ? undefined : next);
      listeners.forEach((listener) => {
        listener();
      });
    },
  };
};
