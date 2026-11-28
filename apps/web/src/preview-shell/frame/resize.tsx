"use client";

import {
  type ReactNode,
  type RefObject,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";

import {
  cn,
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@vllnt/ui";

import { readStored, writeStored } from "./browser";
import {
  type DockSides,
  encodeLayout,
  isCollapsed,
  type Layout,
  PANE_LIMITS,
  type PaneId,
  panelPropsOf,
  restoreLayout,
  syncStepOf,
} from "./layout";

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
  readonly handleLayoutChanged: (layout: Layout) => void;
  readonly panelRef: (id: PaneId) => RefObject<null | PanelHandle>;
  /** Whether the group has reported a layout yet; until then `collapsed` guesses open. */
  readonly reported: boolean;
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

/**
 * One resizable group's handles and memory: restores the layout this
 * browser kept for `storageKey` once the group has a size, keeps each change,
 * and tracks which panes sit collapsed.
 */
export const usePaneGroup = (
  storageKey: string,
  ids: readonly PaneId[],
  axis: "height" | "width",
): PaneGroup => {
  const elementRef = useRef<HTMLDivElement | null>(null);
  const groupRef = useRef<GroupHandle | null>(null);
  const references = useRef(new Map<PaneId, RefObject<null | PanelHandle>>());
  const [layout, setLayout] = useState<Layout>();
  useEffect(() => {
    const size = elementRef.current?.getBoundingClientRect()[axis] ?? 0;
    const restored = restoreLayout(readStored(storageKey), ids, size);
    if (restored !== undefined) groupRef.current?.setLayout(restored);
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
    handleLayoutChanged: (next) => {
      setLayout(next);
      writeStored(storageKey, encodeLayout(next));
    },
    panelRef,
    reported: layout !== undefined,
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
 * in the group, such as a dock shown in a drawer.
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
  useEffect(() => {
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
