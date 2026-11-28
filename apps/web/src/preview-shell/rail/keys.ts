import type { KeyboardEvent } from "react";

import { nextRailIndex } from "./state";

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
