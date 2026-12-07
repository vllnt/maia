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
  | "page"
  | "pullRequest"
  | "session"
  | "settings"
  | "terminal"
  | "usage";

/** Every pane, in the order the "+" menu lists them. */
export const PANE_KINDS: readonly PaneKind[] = [
  "home",
  "page",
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
  page: "right",
  pullRequest: "right",
  session: "right",
  settings: "right",
  terminal: "bottom",
  usage: "right",
};

/**
 * The Project's own panes, Home (its Sessions and goals), Page (the page
 * its people and agents keep, with its history), Automation (its
 * Agents and Routines), GitHub (its repository's pull requests and issues)
 * and Settings: always in one of the docks. A person moves and reorders them
 * like any tab but cannot close them.
 */
export const PINNED_PANES: readonly PaneKind[] = [
  "home",
  "page",
  "automation",
  "github",
  "settings",
];

export const isPinned = (pane: PaneKind) => PINNED_PANES.includes(pane);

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

/**
 * The first visit: the right dock shows the Project's Home (its Sessions
 * first, as the reference draws them), Automation, GitHub and Settings; the bottom drawer holds
 * Terminal and Logs, folded.
 */
export const DEFAULT_LAYOUT: DockLayout = {
  bottom: { active: "terminal", collapsed: true, panes: ["terminal", "logs"] },
  right: { active: "home", collapsed: false, panes: [...PINNED_PANES] },
};

/** The pane a folded, empty dock opens with when a person unfolds it. */
const FIRST_PANE: Readonly<Record<DockId, PaneKind>> = {
  bottom: "terminal",
  right: "home",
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

/** The panes in neither dock: what the "+" menu adds. */
export const closedPanes = (layout: DockLayout): readonly PaneKind[] =>
  PANE_KINDS.filter((pane) => dockOf(layout, pane) === undefined);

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

/** Folds or unfolds a dock; an empty dock unfolds with its first pane. */
export const setCollapsed = (
  layout: DockLayout,
  dock: DockId,
  collapsed: boolean,
): DockLayout => {
  if (!collapsed && layout[dock].panes.length === 0)
    return openPane(layout, FIRST_PANE[dock], dock);
  return withDock(layout, dock, { ...layout[dock], collapsed });
};

export const toggleDock = (layout: DockLayout, dock: DockId): DockLayout =>
  setCollapsed(layout, dock, isOpen(layout, dock));

/** Lets a dock fill its area, or gives the area back; maximizing unfolds the dock. */
export const toggleMaximized = (
  layout: DockLayout,
  dock: DockId,
): DockLayout => {
  if (layout.maximized === dock)
    return { bottom: layout.bottom, right: layout.right };
  const opened = setCollapsed(layout, dock, false);
  return settle({ ...opened, maximized: dock });
};
