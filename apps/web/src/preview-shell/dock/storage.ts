import { Option, Schema } from "effect";

import {
  DEFAULT_LAYOUT,
  type Dock,
  type DockLayout,
  PANE_KINDS,
  type PaneKind,
  PINNED_PANES,
} from "./layout";

/** Where a browser keeps its dock layout. */
export const DOCK_STORAGE_KEY = "maia.preview.dock";

/** The two calls of `Storage` the dock uses; `browser.ts` hands out the real one. */
export type LayoutStorage = {
  readonly getItem: (key: string) => null | string;
  readonly setItem: (key: string, value: string) => void;
};

const JSON_TEXT = Schema.fromJsonString(Schema.Unknown);
const decodeJson = Schema.decodeUnknownOption(JSON_TEXT);
const encodeJson = Schema.encodeSync(JSON_TEXT);

const KNOWN_PANES: ReadonlySet<unknown> = new Set(PANE_KINDS);

const isPane = (value: unknown): value is PaneKind => KNOWN_PANES.has(value);

const recordOf = (value: unknown): Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : {};

/** One stored dock: known panes not already taken, a valid active tab, folded when empty. */
const dockFrom = (
  value: unknown,
  fallback: Dock,
  taken: readonly PaneKind[],
): Dock => {
  const raw = recordOf(value);
  if (!Array.isArray(raw.panes)) return fallback;
  const panes = [...new Set(raw.panes.filter(isPane))].filter(
    (pane) => !taken.includes(pane),
  );
  // The Page tab's pages live in Home now: a stored Page tab opens Home.
  const stored = raw.active === "page" ? "home" : raw.active;
  const active = isPane(stored) && panes.includes(stored) ? stored : panes[0];
  const collapsed =
    panes.length === 0 ||
    (typeof raw.collapsed === "boolean" ? raw.collapsed : fallback.collapsed);
  return active === undefined
    ? { collapsed, panes }
    : { active, collapsed, panes };
};

/** The right dock with every pinned pane that neither dock holds added at its end. */
const withPinned = (right: Dock, bottom: Dock): Dock => {
  const missing = PINNED_PANES.filter(
    (pane) => !right.panes.includes(pane) && !bottom.panes.includes(pane),
  );
  if (missing.length === 0) return right;
  return {
    active: right.active ?? missing[0],
    collapsed: right.panes.length === 0 ? false : right.collapsed,
    panes: [...right.panes, ...missing],
  };
};

/**
 * A stored value as a layout: pinned panes always come back, unknown panes drop, a pane in both docks stays
 * in the right one, and anything unreadable falls back to the default.
 */
export const layoutFrom = (value: unknown): DockLayout => {
  const raw = recordOf(value);
  const right = dockFrom(raw.right, DEFAULT_LAYOUT.right, []);
  const bottom = dockFrom(raw.bottom, DEFAULT_LAYOUT.bottom, right.panes);
  const docks = { bottom, right: withPinned(right, bottom) };
  const maximized = raw.maximized;
  return (maximized === "right" || maximized === "bottom") &&
    !docks[maximized].collapsed
    ? { ...docks, maximized }
    : docks;
};

/** The stored layout, or the default when storage holds none or holds junk. */
export const readLayout = (storage?: LayoutStorage): DockLayout => {
  try {
    const raw = storage?.getItem(DOCK_STORAGE_KEY);
    if (typeof raw !== "string") return DEFAULT_LAYOUT;
    return Option.match(decodeJson(raw), {
      onNone: () => DEFAULT_LAYOUT,
      onSome: layoutFrom,
    });
  } catch {
    return DEFAULT_LAYOUT;
  }
};

/** Stores the layout; when the browser refuses, the layout lasts for this visit. */
export const writeLayout = (layout: DockLayout, storage?: LayoutStorage) => {
  try {
    storage?.setItem(DOCK_STORAGE_KEY, encodeJson(layout));
  } catch {
    // Private windows and full quotas refuse; the layout still works in memory.
  }
};
