"use client";

import {
  type ReactNode,
  type RefObject,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import {
  cn,
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@vllnt/ui";

import { onSizeSettled, readStored, writeStored } from "./browser";
import {
  encodeLayout,
  isCollapsed,
  type Layout,
  PANE_LIMITS,
  type PaneId,
  panelPropsOf,
  pinnedLayoutOf,
  pinnedPxOf,
  restoreLayout,
} from "./layout";
import { type DockSides, syncStepOf } from "./sync";

/** The library's panel handle, as `panelRef` fills it. */
type PanelHandle = {
  readonly collapse: () => void;
  readonly expand: () => void;
  readonly getSize: () => { asPercentage: number; inPixels: number };
  readonly isCollapsed: () => boolean;
  readonly resize: (size: number | string) => void;
};

/** The library's group handle, as `groupRef` fills it. */
type GroupHandle = {
  readonly getLayout: () => Record<string, number>;
  readonly setLayout: (
    layout: Record<string, number>,
  ) => Record<string, number>;
};

export type PaneGroup = {
  readonly collapsed: (id: PaneId) => boolean;
  readonly elementRef: RefObject<HTMLDivElement | null>;
  readonly groupRef: RefObject<GroupHandle | null>;
  readonly handleLayoutChanged: (
    layout: Layout,
    meta?: { readonly isUserInteraction: boolean },
  ) => void;
  readonly panelRef: (id: PaneId) => RefObject<null | PanelHandle>;
  /** Whether the group has reported a layout yet; until then `collapsed` guesses open. */
  readonly reported: boolean;
  /** Sizes the pinned pane from a width chosen elsewhere (`PinnedWidthChange`); nothing without a pinned pane. */
  readonly setPinnedWidth: (
    px: number | undefined,
    from: PinnedWidthChange,
  ) => void;
  /** Collapses an open pane or opens a collapsed one at its last (else default) size. */
  readonly toggle: (id: PaneId) => void;
};

const openPane = (handle: PanelHandle, id: PaneId) => {
  handle.expand();
  const limit = PANE_LIMITS[id];
  if (
    limit.defaultSize !== undefined &&
    handle.getSize().inPixels <= limit.minPx + 1
  )
    handle.resize(limit.defaultSize);
};

/** A pane whose width in px holds on every page: the person's last resize, kept under `key`. */
export type PinnedPane = { readonly id: PaneId; readonly key: string };

/**
 * Where a width for the pinned pane comes from. `first`: the saved width
 * the page read at load, which yields to a width this browser keeps
 * already. `saved`: a saved change, which the browser keeps from now on
 * (`undefined`, a cleared width, keeps the width as dragged). `preview`: a
 * width the pane shows while a preview lasts and the browser never keeps;
 * `undefined` ends the preview. The last width a person chose wins.
 */
export type PinnedWidthChange = "first" | "preview" | "saved";

type PinParts = {
  readonly groupPx: () => number;
  readonly groupRef: RefObject<GroupHandle | null>;
  readonly ids: readonly PaneId[];
  readonly keep: (next: Layout) => void;
  readonly pinned?: PinnedPane;
  /** Whether the group has restored its kept layout; before that, the hook records a width and waits. */
  readonly restored: () => boolean;
};

/**
 * The pinned pane's side of a group: holds the pane at its kept width (or a
 * preview's) whenever the layout changes by anything but a person's
 * resize, and once the group settles at a new size; the filler pane takes
 * the difference. A person's resize keeps the pane's new width. Before the
 * group restores its kept layout, the hook records a width and applies
 * nothing, so the group's default layout never overwrites the kept one.
 */
const usePinnedPane = ({
  groupPx,
  groupRef,
  ids,
  keep,
  pinned,
  restored,
}: PinParts) => {
  const preview = useRef<number>(undefined);
  const apply = (next: Layout): Layout => {
    if (pinned === undefined || !restored()) return next;
    const px = preview.current ?? pinnedPxOf(readStored(pinned.key), pinned.id);
    const fixed =
      px === undefined
        ? undefined
        : pinnedLayoutOf({
            groupPx: groupPx(),
            id: pinned.id,
            ids,
            layout: next,
            px,
          });
    return fixed === undefined
      ? next
      : (groupRef.current?.setLayout(fixed) ?? next);
  };
  const change = (next: Layout, byPerson: boolean): Layout => {
    const size = pinned === undefined ? undefined : next[pinned.id];
    if (pinned === undefined || size === undefined) return next;
    if (!byPerson) return apply(next);
    preview.current = undefined;
    if (size >= 0.5)
      writeStored(pinned.key, String(Math.round((size / 100) * groupPx())));
    return next;
  };
  const repinNow = () => {
    const now = restored() ? groupRef.current?.getLayout() : undefined;
    if (now !== undefined) keep(change(now, false));
  };
  const setWidth = (px: number | undefined, from: PinnedWidthChange) => {
    if (pinned === undefined) return;
    const first = from === "first" && readStored(pinned.key) !== undefined;
    preview.current = from === "preview" ? px : undefined;
    if (from !== "preview" && px !== undefined && !first)
      writeStored(pinned.key, String(px));
    repinNow();
  };
  return { change, repinNow, setWidth };
};

/**
 * One resizable group's handles and memory: restores the layout this
 * browser kept for `storageKey` once the group has a size, keeps each change,
 * and tracks which panes sit collapsed. A `pinned` pane holds its width in
 * px (`usePinnedPane`).
 */
export const usePaneGroup = ({
  axis,
  ids,
  pinned,
  storageKey,
}: {
  readonly axis: "height" | "width";
  readonly ids: readonly PaneId[];
  readonly pinned?: PinnedPane;
  readonly storageKey: string;
}): PaneGroup => {
  const elementRef = useRef<HTMLDivElement | null>(null);
  const groupRef = useRef<GroupHandle | null>(null);
  const references = useRef(new Map<PaneId, RefObject<null | PanelHandle>>());
  const [layout, setLayout] = useState<Layout>();
  const restored = useRef(false);
  const keep = (next: Layout) => {
    setLayout(next);
    writeStored(storageKey, encodeLayout(next));
  };
  const pin = usePinnedPane({
    groupPx: () => elementRef.current?.getBoundingClientRect()[axis] ?? 0,
    groupRef,
    ids,
    keep,
    ...(pinned === undefined ? {} : { pinned }),
    restored: () => restored.current,
  });
  const repinRestored = useEffectEvent(() => {
    pin.repinNow();
  });
  const pinning = pinned !== undefined;
  useEffect(() => {
    const element = elementRef.current;
    if (!pinning || element === null) return;
    return onSizeSettled(element, repinRestored);
  }, [pinning]);
  useEffect(() => {
    const size = elementRef.current?.getBoundingClientRect()[axis] ?? 0;
    const kept = restoreLayout(readStored(storageKey), ids, size);
    if (kept !== undefined) groupRef.current?.setLayout(kept);
    restored.current = true;
    repinRestored();
  }, [axis, ids, storageKey]);
  const panelRef = (id: PaneId) => {
    const existing = references.current.get(id);
    if (existing !== undefined) return existing;
    const created: RefObject<null | PanelHandle> = { current: null };
    references.current.set(id, created);
    return created;
  };
  return {
    collapsed: (id) => isCollapsed(layout, id),
    elementRef,
    groupRef,
    handleLayoutChanged: (next, meta) => {
      keep(pin.change(next, meta?.isUserInteraction === true));
    },
    panelRef,
    reported: layout !== undefined,
    setPinnedWidth: pin.setWidth,
    toggle: (id) => {
      const handle = panelRef(id).current;
      if (handle === null) return;
      if (handle.isCollapsed()) openPane(handle, id);
      else handle.collapse();
    },
  };
};

/**
 * Keeps a dock and the pane that holds it in step (`syncStepOf`): the
 * dock's own buttons and shortcuts open or close the pane, and dragging the
 * pane shut (or open) folds (or unfolds) the dock. Off while the pane is not
 * in the group, such as a dock shown in a drawer. It runs before paint, so a
 * page without the dock shuts its pane before the person sees it open.
 */
export const useDockSync = ({
  dockOpen,
  enabled,
  group,
  id,
  setDockOpen,
}: {
  readonly dockOpen: boolean;
  readonly enabled: boolean;
  readonly group: PaneGroup;
  readonly id: PaneId;
  readonly setDockOpen: (open: boolean) => void;
}) => {
  const paneOpen = group.reported ? !group.collapsed(id) : undefined;
  const seen = useRef<DockSides>(undefined);
  const apply = useEffectEvent((now: DockSides) => {
    const step = syncStepOf(seen.current, now);
    seen.current = now;
    const handle = group.panelRef(id).current;
    if (step === "fold-dock" || step === "unfold-dock")
      setDockOpen(step === "unfold-dock");
    else if (step === "collapse-pane") handle?.collapse();
    else if (step === "expand-pane" && handle !== null) openPane(handle, id);
  });
  useLayoutEffect(() => {
    if (!enabled) seen.current = undefined;
    else if (paneOpen === undefined) apply({ dock: dockOpen });
    else apply({ dock: dockOpen, pane: paneOpen });
  }, [dockOpen, enabled, paneOpen]);
};

const HANDLE =
  "relative z-10 flex-none bg-transparent outline-none after:absolute after:transition-colors data-[separator=hover]:after:bg-[oklch(var(--shell-text-muted)/0.6)] data-[separator=active]:after:bg-[oklch(var(--status-unread))] data-[separator=focus]:after:bg-[oklch(var(--status-unread))]";
const VERTICAL_HANDLE =
  "w-0 cursor-col-resize after:inset-y-2 after:-left-[1.5px] after:w-[3px]";
const HORIZONTAL_HANDLE =
  "h-0 w-full cursor-row-resize after:inset-x-2 after:-top-[1.5px] after:h-[3px]";

/** A divider a person drags, double-clicks to reset, or moves with the arrow keys. */
export const PaneHandle = ({
  label,
  orientation,
}: {
  readonly label: string;
  readonly orientation: "horizontal" | "vertical";
}) => (
  <ResizableHandle
    aria-label={label}
    className={cn(
      HANDLE,
      orientation === "vertical" ? VERTICAL_HANDLE : HORIZONTAL_HANDLE,
    )}
  />
);

/** A pane of a group: its limits come from `PANE_LIMITS`. */
export const Pane = ({
  children,
  className,
  group,
  id,
}: {
  readonly children: ReactNode;
  readonly className?: string;
  readonly group: PaneGroup;
  readonly id: PaneId;
}) => (
  <ResizablePanel
    {...panelPropsOf(id)}
    className={cn("min-h-0 min-w-0", className)}
    panelRef={group.panelRef(id)}
  >
    {children}
  </ResizablePanel>
);

/** A resizable row or column whose layout this browser remembers. */
export const PaneGroupView = ({
  children,
  className,
  defaultLayout,
  group,
  orientation,
}: {
  readonly children: ReactNode;
  readonly className?: string;
  readonly defaultLayout?: Layout;
  readonly group: PaneGroup;
  readonly orientation: "horizontal" | "vertical";
}) => (
  <ResizablePanelGroup
    className={className}
    defaultLayout={defaultLayout}
    elementRef={group.elementRef}
    groupRef={group.groupRef}
    onLayoutChanged={group.handleLayoutChanged}
    orientation={orientation}
  >
    {children}
  </ResizablePanelGroup>
);
