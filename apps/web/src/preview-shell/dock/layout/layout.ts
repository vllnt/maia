/**
 * The dock model: two docks (the right sidebar and the bottom drawer), each
 * an ordered list of pane tabs with one active tab. Plain data and pure
 * operations; the frame owns the docks' sizes, this module owns what they
 * hold and whether they are open.
 */

export type DockId = "bottom" | "right";

export type PaneKind =
  | "automation"
  | "browser"
  | "changes"
  | "checks"
  | "files"
  | "github"
  | "home"
  | "linkedPullRequests"
  | "logs"
  | "pullRequest"
  | "session"
  | "settings"
  | "terminal"
  | "usage";

/** Every pane, in the order the "+" menu lists them. */
export const PANE_KINDS: readonly PaneKind[] = [
  "home",
  "automation",
  "github",
  "settings",
  "usage",
  "session",
  "terminal",
  "files",
  "changes",
  "pullRequest",
  "linkedPullRequests",
  "checks",
  "browser",
  "logs",
];

/**
 * Where a pane opens when nothing says otherwise, after the common IDE
 * layout: lists and reviews beside the work, streams of output under it.
 */
export const HOME_DOCK: Readonly<Record<PaneKind, DockId>> = {
  automation: "right",
  browser: "right",
  changes: "right",
  checks: "bottom",
  files: "right",
  github: "right",
  home: "right",
  linkedPullRequests: "right",
  logs: "bottom",
  pullRequest: "right",
  session: "right",
  settings: "right",
  terminal: "bottom",
  usage: "right",
};

/** A page that shows one Session shows its panes; any other page shows its Project's. */
export type DockScope = "project" | "session";

/** The panes each scope offers, in the order the "+" menu lists them. */
export const SCOPE_PANES: Readonly<Record<DockScope, readonly PaneKind[]>> = {
  project: ["home", "automation", "github", "settings", "usage"],
  session: [
    "session",
    "changes",
    "files",
    "browser",
    "pullRequest",
    "linkedPullRequests",
    "checks",
    "usage",
    "terminal",
    "logs",
  ],
};

export const inScope = (scope: DockScope, pane: PaneKind) =>
  SCOPE_PANES[scope].includes(pane);

/**
 * The panes always in one of the docks, by scope: the Project's Home (its
 * Sessions, goals and pages), Automation (its Agents and Routines), GitHub
 * and Settings; a Session's own Session tab. A person moves and reorders
 * them like any tab but cannot close them.
 */
export const PINNED_PANES: Readonly<Record<DockScope, readonly PaneKind[]>> = {
  project: ["home", "automation", "github", "settings"],
  session: ["session"],
};

export const isPinned = (pane: PaneKind) =>
  PINNED_PANES.project.includes(pane) || PINNED_PANES.session.includes(pane);

export type Dock = {
  /** Absent while the dock holds no pane, and set whenever it holds one. */
  readonly active?: PaneKind;
  /** Folded out of sight; a dock with no pane always folds. */
  readonly collapsed: boolean;
  readonly panes: readonly PaneKind[];
};

export type DockLayout = {
  readonly bottom: Dock;
  /** The dock that fills its whole area (the centre column, or the card), if any. */
  readonly maximized?: DockId;
  readonly right: Dock;
};

/** Where a moved tab lands: a dock, and the tab it goes before (the end when absent). */
export type Place = { readonly dock: DockId; readonly index?: number };

const FOLDED: Dock = { collapsed: true, panes: [] };

/** The first visit: a Project's pinned tabs; a Session's tab, with Terminal and Logs folded below. */
const DEFAULT_LAYOUTS: Readonly<Record<DockScope, DockLayout>> = {
  project: {
    bottom: FOLDED,
    right: { active: "home", collapsed: false, panes: PINNED_PANES.project },
  },
  session: {
    bottom: {
      active: "terminal",
      collapsed: true,
      panes: ["terminal", "logs"],
    },
    right: { active: "session", collapsed: false, panes: ["session"] },
  },
};

export const defaultLayoutOf = (scope: DockScope): DockLayout =>
  DEFAULT_LAYOUTS[scope];

/** The pane a folded, empty dock opens with when a person unfolds it; a Project has no bottom pane. */
const FIRST_PANE: Readonly<
  Record<DockScope, Partial<Record<DockId, PaneKind>>>
> = {
  project: { right: "home" },
  session: { bottom: "terminal", right: "session" },
};

export const otherDock = (dock: DockId): DockId =>
  dock === "right" ? "bottom" : "right";

export const dockOf = (
  layout: DockLayout,
  pane: PaneKind,
): DockId | undefined => {
  if (layout.right.panes.includes(pane)) return "right";
  if (layout.bottom.panes.includes(pane)) return "bottom";
  return undefined;
};

/** A dock shows when it holds a pane and is not folded. */
export const isOpen = (layout: DockLayout, dock: DockId) =>
  !layout[dock].collapsed && layout[dock].panes.length > 0;

const foldEmpty = (dock: Dock): Dock =>
  dock.panes.length === 0 ? { collapsed: true, panes: [] } : dock;

/** Keeps the invariants: an empty dock folds, and a folded dock drops its maximize. */
const settle = (layout: DockLayout): DockLayout => {
  const docks = {
    bottom: foldEmpty(layout.bottom),
    right: foldEmpty(layout.right),
  };
  const maximized = layout.maximized;
  return maximized !== undefined && !docks[maximized].collapsed
    ? { ...docks, maximized }
    : docks;
};

const withDock = (layout: DockLayout, id: DockId, dock: Dock): DockLayout =>
  settle({ ...layout, [id]: dock });

/** The tab that takes over when `pane` leaves: the next one, else the one before. */
const successorOf = (
  panes: readonly PaneKind[],
  pane: PaneKind,
): PaneKind | undefined => {
  const index = panes.indexOf(pane);
  return panes[index + 1] ?? panes[index - 1];
};

const withoutPane = (dock: Dock, pane: PaneKind): Dock => {
  const panes = dock.panes.filter((each) => each !== pane);
  const active =
    dock.active === pane ? successorOf(dock.panes, pane) : dock.active;
  return active === undefined
    ? { collapsed: dock.collapsed, panes }
    : { active, collapsed: dock.collapsed, panes };
};

/** Shows `pane` in its dock and unfolds the dock; a pane in no dock changes nothing. */
export const activatePane = (
  layout: DockLayout,
  pane: PaneKind,
): DockLayout => {
  const dock = dockOf(layout, pane);
  if (dock === undefined) return layout;
  return withDock(layout, dock, {
    ...layout[dock],
    active: pane,
    collapsed: false,
  });
};

/** Removes `pane` from its dock; the dock folds once it holds nothing. A pinned pane stays. */
export const closePane = (layout: DockLayout, pane: PaneKind): DockLayout => {
  const dock = dockOf(layout, pane);
  if (dock === undefined || isPinned(pane)) return layout;
  return withDock(layout, dock, withoutPane(layout[dock], pane));
};

/**
 * Puts `pane` in `place.dock` before the tab now at `place.index`, shows it
 * and unfolds that dock. Within one dock this reorders.
 */
export const movePane = (
  layout: DockLayout,
  pane: PaneKind,
  place: Place,
): DockLayout => {
  const { dock: to, index } = place;
  const from = dockOf(layout, pane);
  const target = layout[to].panes;
  const requested = Math.max(
    0,
    Math.min(index ?? target.length, target.length),
  );
  const at =
    from === to && requested > target.indexOf(pane) ? requested - 1 : requested;
  const removed =
    from === undefined
      ? layout
      : settle({ ...layout, [from]: withoutPane(layout[from], pane) });
  const panes = [...removed[to].panes];
  panes.splice(at, 0, pane);
  return withDock(removed, to, { active: pane, collapsed: false, panes });
};

/**
 * Brings `pane` into sight: in its dock if it has one, else at the end of
 * `to` or of its home dock.
 */
export const openPane = (
  layout: DockLayout,
  pane: PaneKind,
  to?: DockId,
): DockLayout => {
  const current = dockOf(layout, pane);
  if (current !== undefined && (to === undefined || to === current))
    return activatePane(layout, pane);
  return movePane(layout, pane, { dock: to ?? HOME_DOCK[pane] });
};

/** Folds or unfolds a dock; an empty dock stays folded (`unfoldDock` gives it a pane). */
export const setCollapsed = (
  layout: DockLayout,
  dock: DockId,
  collapsed: boolean,
): DockLayout => withDock(layout, dock, { ...layout[dock], collapsed });

/** Unfolds a dock; an empty one opens its scope's first pane, and stays folded where the scope has none. */
export const unfoldDock = (
  layout: DockLayout,
  dock: DockId,
  scope: DockScope,
): DockLayout => {
  const first = FIRST_PANE[scope][dock];
  if (layout[dock].panes.length > 0) return setCollapsed(layout, dock, false);
  return first === undefined ? layout : openPane(layout, first, dock);
};

export const toggleDock = (
  layout: DockLayout,
  dock: DockId,
  scope: DockScope,
): DockLayout =>
  isOpen(layout, dock)
    ? setCollapsed(layout, dock, true)
    : unfoldDock(layout, dock, scope);

/** Lets a dock fill its area, or gives the area back; maximizing unfolds the dock (an empty one stays folded). */
export const toggleMaximized = (
  layout: DockLayout,
  dock: DockId,
): DockLayout => {
  if (layout.maximized === dock)
    return { bottom: layout.bottom, right: layout.right };
  const opened = setCollapsed(layout, dock, false);
  return settle({ ...opened, maximized: dock });
};
