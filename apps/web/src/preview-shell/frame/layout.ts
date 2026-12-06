/**
 * The frame's pane limits and layout memory, as plain data and pure
 * functions. The resizable group (`@vllnt/ui`'s `ResizablePanelGroup`) owns
 * dragging and the separator keys; this module gives it each pane's default,
 * floor and cap (from SPEC.md), picks the frame for a window width, and fits
 * a remembered layout to the current width.
 */

/** Three panes, rail plus centre, or the centre alone with drawers. */
export type FrameMode = "desktop" | "mobile" | "tablet";

/** The narrowest window that keeps the rail beside the centre. */
export const TABLET_MIN_WIDTH = 768;
/** The narrowest window that keeps all three panes side by side. */
export const DESKTOP_MIN_WIDTH = 1100;

export const frameModeOf = (width: number): FrameMode => {
  if (width >= DESKTOP_MIN_WIDTH) return "desktop";
  if (width >= TABLET_MIN_WIDTH) return "tablet";
  return "mobile";
};

/** The docks as phone sheets: the right dock's drawer and the bottom dock. */
export type Sheet = "bottom" | "panel";

export type SheetsOpen = Readonly<Record<Sheet, boolean>>;

const SHEETS: readonly Sheet[] = ["panel", "bottom"];

/**
 * The sheet a phone shows when both docks are open: the one opened last.
 * When it closes the other one shows; `undefined` while neither is open.
 */
export const frontSheetOf = (
  before: SheetsOpen,
  now: SheetsOpen,
  front?: Sheet,
): Sheet | undefined => {
  const opened = SHEETS.find((sheet) => now[sheet] && !before[sheet]);
  if (opened !== undefined) return opened;
  if (front !== undefined && now[front]) return front;
  return SHEETS.find((sheet) => now[sheet]);
};

/** The panes of the horizontal row and the two parts of the centre column. */
export type PaneId = "bottom" | "centre" | "chat" | "panel" | "rail";

export type PaneLimit = {
  /** Dragging this far past the floor collapses the pane. */
  readonly collapseDragPx?: number;
  readonly collapsible: boolean;
  /** A CSS size the library reads (`264px`, `44.5%`); absent for the pane that takes the rest. */
  readonly defaultSize?: string;
  readonly maxPx: number;
  readonly minPx: number;
};

/**
 * Widths (and the bottom dock's height) in CSS px. The defaults: rail 264
 * (the reference), the right dock 38% of the row and the bottom dock 30% of
 * the column (the docks research), the centre the rest. The floors keep each
 * pane usable: the rail's names and marks, the conversation (360), the right
 * dock's two-line rows (the spec's 20rem). The caps stop one pane crowding
 * the others (the right dock's is 60% of a 1440 window).
 */
export const PANE_LIMITS: Readonly<Record<PaneId, PaneLimit>> = {
  bottom: {
    collapseDragPx: 48,
    collapsible: true,
    defaultSize: "30%",
    maxPx: 640,
    minPx: 120,
  },
  centre: { collapsible: false, maxPx: Number.POSITIVE_INFINITY, minPx: 360 },
  chat: { collapsible: false, maxPx: Number.POSITIVE_INFINITY, minPx: 200 },
  panel: {
    collapseDragPx: 64,
    collapsible: true,
    defaultSize: "38%",
    maxPx: 864,
    minPx: 320,
  },
  rail: {
    collapseDragPx: 64,
    collapsible: true,
    defaultSize: "264px",
    maxPx: 400,
    minPx: 200,
  },
};

/** The props a `ResizablePanel` takes for a pane: pixel numbers, CSS strings. */
export const panelPropsOf = (id: PaneId) => {
  const limit = PANE_LIMITS[id];
  return {
    collapsedSize: limit.collapsible ? 0 : undefined,
    collapsedThreshold: limit.collapseDragPx,
    collapsible: limit.collapsible,
    defaultSize: limit.defaultSize,
    id,
    maxSize: Number.isFinite(limit.maxPx) ? limit.maxPx : undefined,
    minSize: limit.minPx,
  };
};

const DESKTOP_PANES: readonly PaneId[] = ["rail", "centre", "panel"];
const TABLET_PANES: readonly PaneId[] = ["rail", "centre"];
const MOBILE_PANES: readonly PaneId[] = [];

/** The panes of the horizontal row in each mode, in order; the same array each call. */
export const rowPanesOf = (mode: FrameMode): readonly PaneId[] => {
  switch (mode) {
    case "desktop":
      return DESKTOP_PANES;
    case "mobile":
      return MOBILE_PANES;
    case "tablet":
      return TABLET_PANES;
  }
};

/** The centre column's panes: the conversation above the bottom dock. */
export const COLUMN_PANES: readonly PaneId[] = ["chat", "bottom"];

/** A group's sizes in percent of the group, by pane id (the library's shape). */
export type Layout = Readonly<Record<string, number>>;

/** Where a browser remembers one group's layout. */
export const layoutKeyOf = (group: "column" | FrameMode) =>
  `maia.preview.frame.${group}`;

const round = (value: number) => Math.round(value * 1000) / 1000;

/**
 * Where a browser remembers the rail's width in px: one width for every
 * page and frame mode, the person's last resize. The group's layout is in
 * percent of the row, and the row loses or gains the right dock from page
 * to page, so the rail's percentage alone would change its width.
 */
export const RAIL_WIDTH_KEY = "maia.preview.frame.rail-px";

/** A remembered pane width in px, within the pane's limits; else its default px. */
export const pinnedPxOf = (raw: string | undefined, id: PaneId) => {
  const limit = PANE_LIMITS[id];
  const saved = Number(raw);
  if (raw !== undefined && raw !== "" && Number.isFinite(saved))
    return Math.min(limit.maxPx, Math.max(limit.minPx, saved));
  const fallback = /^(\d+)px$/u.exec(limit.defaultSize ?? "")?.[1];
  return fallback === undefined ? undefined : Number(fallback);
};

/** A pane under half a percent reads as collapsed. */
export const isCollapsed = (layout: Layout | undefined, id: PaneId) => {
  const size = layout?.[id];
  return size !== undefined && size < 0.5;
};

/** Writes a layout as `centre=40;panel=40;rail=20`, the form a browser keeps. */
export const encodeLayout = (layout: Layout) =>
  Object.entries(layout)
    .toSorted(([a], [b]) => a.localeCompare(b))
    .map(([id, size]) => `${id}=${round(size)}`)
    .join(";");

const PERCENT = /^\d{1,3}(?:\.\d+)?$/u;

/** Reads `centre=40;…` back: these panes and no others, each 0 to 100, about 100 together. */
export const decodeLayout = (
  raw: string | undefined,
  ids: readonly PaneId[],
): readonly number[] | undefined => {
  const pairs = new Map(
    (raw ?? "").split(";").map((pair) => {
      const [id = "", size = ""] = pair.split("=");
      return [id, PERCENT.test(size) ? Number(size) : Number.NaN] as const;
    }),
  );
  const sizes = ids.map((id) => pairs.get(id) ?? Number.NaN);
  const total = sizes.reduce((sum, size) => sum + size, 0);
  const valid =
    pairs.size === ids.length &&
    sizes.every((size) => size <= 100) &&
    Math.abs(total - 100) <= 1;
  return valid ? sizes : undefined;
};

/** Each side pane's pixel size clamped to its limits; a collapsed one stays at 0. */
const clampedSides = (
  sizes: readonly number[],
  ids: readonly PaneId[],
  groupPx: number,
) =>
  new Map<PaneId, number>(
    ids.map((id, index) => {
      const limit = PANE_LIMITS[id];
      const size = ((sizes[index] ?? 0) / 100) * groupPx;
      if (limit.defaultSize === undefined) return [id, 0];
      if (limit.collapsible && size < 0.5) return [id, 0];
      return [id, Math.min(limit.maxPx, Math.max(limit.minPx, size))];
    }),
  );

/** Takes `deficit` px back from the open side panes, last pane first; returns what is still missing. */
const giveBack = (
  px: Map<PaneId, number>,
  ids: readonly PaneId[],
  deficit: number,
) =>
  ids.toReversed().reduce((missing, id) => {
    const size = px.get(id) ?? 0;
    const limit = PANE_LIMITS[id];
    if (missing <= 0 || limit.defaultSize === undefined || size === 0)
      return missing;
    const give = Math.min(missing, size - limit.minPx);
    px.set(id, size - give);
    return missing - give;
  }, deficit);

/** A pinned pane's width to hold in a group's layout. */
type PinRequest = {
  readonly groupPx: number;
  readonly id: PaneId;
  /** The group's panes; the one without a default is the filler. */
  readonly ids: readonly PaneId[];
  readonly layout: Layout;
  readonly px: number;
};

/** Each pane's size in px, from a layout in percent of `groupPx`. */
const pxMapOf = (layout: Layout, ids: readonly PaneId[], groupPx: number) =>
  new Map<PaneId, number>(
    ids.map((pane) => [pane, ((layout[pane] ?? 0) / 100) * groupPx]),
  );

/**
 * The layout that holds `id` at `px` in a group `groupPx` wide, or
 * `undefined` when nothing needs to move: the pane is absent or collapsed,
 * or already within a pixel of `px`. The filler pane (the one without a
 * default) takes the difference. When that would put the filler under its
 * floor, the other open side panes give space back down to their floors,
 * then `id` itself down to its own; a group too narrow for every floor
 * gives `undefined`.
 */
export const pinnedLayoutOf = ({
  groupPx,
  id,
  ids,
  layout,
  px,
}: PinRequest): Layout | undefined => {
  const filler = ids.find(
    (pane) => PANE_LIMITS[pane].defaultSize === undefined,
  );
  const sizes = pxMapOf(layout, ids, groupPx);
  const moved = Math.abs(px - (sizes.get(id) ?? 0)) >= 1;
  const open = (layout[id] ?? 0) >= 0.5 && groupPx > 0;
  if (!open || filler === undefined || !moved) return undefined;
  sizes.set(id, px);
  sizes.set(filler, 0);
  const sides = ids.filter((pane) => pane !== filler && pane !== id);
  const taken = () => [...sizes.values()].reduce((sum, size) => sum + size, 0);
  const floor = PANE_LIMITS[filler].minPx - (groupPx - taken());
  if (giveBack(sizes, [id, ...sides], floor) > 0) return undefined;
  sizes.set(filler, groupPx - taken());
  return Object.fromEntries(
    ids
      .filter((pane) => layout[pane] !== undefined)
      .map((pane) => [pane, round(((sizes.get(pane) ?? 0) / groupPx) * 100)]),
  );
};

/**
 * Fits a remembered layout to the current group size: each side pane keeps
 * its fraction within its limits (a collapsed one stays collapsed), the
 * filler pane (the one without a default) takes the rest, and when the rest
 * falls under the filler's floor the side panes give space back. Anything
 * unreadable, or a layout that cannot fit, gives `undefined`: the defaults.
 */
export const restoreLayout = (
  raw: string | undefined,
  ids: readonly PaneId[],
  groupPx: number,
): Layout | undefined => {
  const sizes = decodeLayout(raw, ids);
  const filler = ids.find((id) => PANE_LIMITS[id].defaultSize === undefined);
  if (sizes === undefined || filler === undefined || groupPx <= 0)
    return undefined;
  const px = clampedSides(sizes, ids, groupPx);
  const sides = () => [...px.values()].reduce((sum, size) => sum + size, 0);
  if (giveBack(px, ids, PANE_LIMITS[filler].minPx - (groupPx - sides())) > 0)
    return undefined;
  px.set(filler, groupPx - sides());
  return Object.fromEntries(
    ids.map((id) => [id, round(((px.get(id) ?? 0) / groupPx) * 100)]),
  );
};

/**
 * Whether a dock shows, as the dock's layout and the frame's pane each see
 * it. `pane` is absent until the group has reported its first layout.
 */
export type DockSides = { readonly dock: boolean; readonly pane?: boolean };

export type SyncStep =
  "collapse-pane" | "expand-pane" | "fold-dock" | "unfold-dock";

/**
 * What brings a dock and the pane that holds it back into step. A drag that
 * collapses or reopens the pane moves the dock; anything else (the dock's
 * own buttons, a shortcut, the first render) moves the pane. Nothing moves
 * until the group has reported a layout, and its first report is never a
 * drag: on a reload it reports its default size before the stored one, and
 * reading that as a drag folded a stored open dock.
 */
export const syncStepOf = (
  seen: DockSides | undefined,
  now: DockSides,
): SyncStep | undefined => {
  if (now.pane === undefined || now.dock === now.pane) return undefined;
  const paneMoved =
    seen?.dock === now.dock &&
    seen.pane !== undefined &&
    seen.pane !== now.pane;
  if (paneMoved) return now.pane ? "unfold-dock" : "fold-dock";
  return now.dock ? "expand-pane" : "collapse-pane";
};
