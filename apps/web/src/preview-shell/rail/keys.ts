import type { KeyboardEvent } from "react";

import { nextRailIndex, treeKeyActionOf } from "./state";

/**
 * A rail row's key handler: ArrowUp, ArrowDown, Home and End move the focus
 * between the rows (`data-rail-row`) of the enclosing rail.
 */
export const handleRailKey = (event: KeyboardEvent<HTMLElement>) => {
  if (event.altKey || event.ctrlKey || event.metaKey) return;
  const row = event.currentTarget;
  const rail = row.closest("nav");
  if (rail === null) return;
  const rows = [...rail.querySelectorAll<HTMLElement>("[data-rail-row]")];
  const next = nextRailIndex(rows.length, rows.indexOf(row), event.key);
  if (next === undefined) return;
  event.preventDefault();
  rows[next]?.focus();
};

/** Left steps from a nested row back to its Project row. */
export const handleParentKey = (event: KeyboardEvent<HTMLElement>) => {
  if (event.altKey || event.ctrlKey || event.metaKey) return;
  if (treeKeyActionOf(event.key, { level: 2 }) !== "parent") return;
  const parent = event.currentTarget
    .closest("[data-rail-project]")
    ?.querySelector<HTMLElement>("[data-rail-project-row]");
  if (parent === null || parent === undefined) return;
  event.preventDefault();
  parent.focus();
};
