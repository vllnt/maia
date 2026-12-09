import { Option, Schema } from "effect";

import {
  defaultLayoutOf,
  type Dock,
  type DockLayout,
  type DockScope,
  inScope,
  PANE_KINDS,
  type PaneKind,
  PINNED_PANES,
} from "./layout";

/** Where a browser keeps the Project dock layout. */
export const DOCK_STORAGE_KEY = "maia.preview.dock";

/** Where a browser keeps the Session dock layout, one for every Session, and each Session's own right tab. */
export const SESSION_DOCK_STORAGE_KEY = "maia.preview.dock.session";

/** The Sessions that keep their own right tab, at most; the one seen longest ago goes first. */
export const SESSION_TABS_KEPT = 50;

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

/** One stored dock: known panes that `allowed` keeps, a valid active tab, folded when empty. */
const dockFrom = (
  value: unknown,
  fallback: Dock,
  allowed: (pane: PaneKind) => boolean,
): Dock => {
  const raw = recordOf(value);
  if (!Array.isArray(raw.panes)) return fallback;
  const panes = [...new Set(raw.panes.filter(isPane))].filter(allowed);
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

/** The right dock with every pinned pane of the scope that neither dock holds added at its end. */
const withPinned = (right: Dock, bottom: Dock, scope: DockScope): Dock => {
  const missing = PINNED_PANES[scope].filter(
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
 * A stored value as a layout of `scope`: pinned panes always come back,
 * unknown panes and the other scope's drop, a pane in both docks stays in
 * the right one, and anything unreadable falls back to the default.
 */
export const layoutFrom = (value: unknown, scope: DockScope): DockLayout => {
  const fallback = defaultLayoutOf(scope);
  const raw = recordOf(value);
  const right = dockFrom(raw.right, fallback.right, (pane) =>
    inScope(scope, pane),
  );
  const bottom = dockFrom(
    raw.bottom,
    fallback.bottom,
    (pane) => inScope(scope, pane) && !right.panes.includes(pane),
  );
  const docks = { bottom, right: withPinned(right, bottom, scope) };
  const maximized = raw.maximized;
  return (maximized === "right" || maximized === "bottom") &&
    !docks[maximized].collapsed
    ? { ...docks, maximized }
    : docks;
};

/** The parsed value under `key`, or none when storage holds none, holds junk or refuses. */
const readJson = (key: string, storage?: LayoutStorage): unknown => {
  try {
    const raw = storage?.getItem(key);
    return typeof raw === "string"
      ? Option.getOrUndefined(decodeJson(raw))
      : undefined;
  } catch {
    return undefined;
  }
};

const writeJson = (key: string, value: unknown, storage?: LayoutStorage) => {
  try {
    storage?.setItem(key, encodeJson(value));
  } catch {
    // Private windows and full quotas refuse; the layout still works in memory.
  }
};

/** The right dock as the Session left it, tab and fold; a Session seen for the first time opens on its Session tab. */
const withSessionTab = (layout: DockLayout, tab: unknown): DockLayout => {
  const { panes } = layout.right;
  if (panes.length === 0) return layout;
  const raw = recordOf(tab);
  const first = panes.includes("session") ? "session" : layout.right.active;
  const active =
    isPane(raw.active) && panes.includes(raw.active) ? raw.active : first;
  const collapsed = raw.collapsed === true;
  const right = {
    ...layout.right,
    collapsed,
    ...(active === undefined ? {} : { active }),
  };
  return collapsed && layout.maximized === "right"
    ? { bottom: layout.bottom, right }
    : { ...layout, right };
};

/**
 * The stored layout of the page in view: the Project layout, or with a
 * Session the one Session layout with that Session's own right tab; the
 * scope's default when storage holds none or holds junk.
 */
export const readLayout = (
  storage?: LayoutStorage,
  sessionId?: string,
): DockLayout => {
  if (sessionId === undefined)
    return layoutFrom(readJson(DOCK_STORAGE_KEY, storage), "project");
  const stored = recordOf(readJson(SESSION_DOCK_STORAGE_KEY, storage));
  return withSessionTab(
    layoutFrom(stored.layout, "session"),
    recordOf(stored.tabs)[sessionId],
  );
};

/**
 * Stores the layout; with a Session, the Session layout and that Session's
 * right tab, its entry moved last and the oldest dropped past
 * `SESSION_TABS_KEPT`. It reads the stored tabs again right before writing,
 * so two windows each keep their own Session's entry.
 */
export const writeLayout = (
  layout: DockLayout,
  storage?: LayoutStorage,
  sessionId?: string,
) => {
  if (sessionId === undefined) {
    writeJson(DOCK_STORAGE_KEY, layout, storage);
    return;
  }
  const stored = recordOf(readJson(SESSION_DOCK_STORAGE_KEY, storage)).tabs;
  const others = Object.entries(recordOf(stored)).filter(
    ([id]) => id !== sessionId,
  );
  const { active, collapsed } = layout.right;
  const own = active === undefined ? { collapsed } : { active, collapsed };
  const tabs = Object.fromEntries(
    [...others, [sessionId, own]].slice(-SESSION_TABS_KEPT),
  );
  writeJson(SESSION_DOCK_STORAGE_KEY, { layout, tabs }, storage);
};
