"use client";

import { type ReactNode, useMemo } from "react";

import { useAgentList, withAgentList } from "../../agents";
import { useUndo, withoutSessions } from "../../attention";
import { createDraftStore } from "../../conversation";
import { useDock } from "../../dock";
import {
  type FrameMode,
  hasProjectPanel,
  layoutKeyOf,
  Pane,
  type PaneGroup,
  PaneGroupView,
  PaneHandle,
  type PreviewStore,
  RAIL_WIDTH_KEY,
  routeOfSegments,
  rowPanesOf,
  type SidebarContext,
  sidebarContextOf,
  useDockSync,
  usePaneGroup,
  useShellStatus,
  withWorkspaceSuggestions,
} from "../../frame";
import { PanelSkeleton, RailSkeleton } from "../../frame-pages";
import { useShellSegments } from "../../navigation";
import {
  togglesOf,
  useFrameMode,
  useFrontSheet,
  useLayerHistory,
  useLocalData,
  useOverlay,
  usePanelReveal,
} from "../use-frame";

import {
  CentreCard,
  FrameDock,
  PanelCard,
  RAIL_ID,
  type SheetState,
  useColumnGroup,
} from "./regions";
import {
  SidebarRegion,
  useBackToAppHref,
  useEscapeTo,
  useRememberAppPath,
} from "./sidebar";
import { useFrameActions, useLauncher } from "./use-actions";

type SidebarProps = {
  readonly backHref: string;
  readonly context: SidebarContext;
  readonly store: PreviewStore;
};

/**
 * The sidebar's contents for the route's context. The Workspace rail shows
 * its rows' shape until the Node answered; Settings needs no Node data, so
 * its list shows at once. A first read that failed shows the rail itself,
 * whose counts say "—", never a shape that waits forever. Nothing shows when
 * signed out.
 */
export const FrameRail = (props: SidebarProps) => {
  const status = useShellStatus();
  if (status === "signed-out") return null;
  return status === "ready" ||
    status === "failed" ||
    props.context.kind === "settings" ? (
    <SidebarRegion {...props} />
  ) : (
    <RailSkeleton />
  );
};

/**
 * The right dock: the Sessions panel's shape until the Node answered.
 * Nothing when signed out, or when the first read failed: the centre says
 * why and offers Retry.
 */
export const FramePanel = (props: Parameters<typeof FrameDock>[0]) => {
  const status = useShellStatus();
  const { ready } = useDock();
  if (status === "ready" && ready) return <FrameDock {...props} />;
  return status === "signed-out" || status === "failed" ? null : (
    <PanelSkeleton />
  );
};

type RowProps = {
  /** The page has the right panel (`hasProjectPanel`). */
  readonly allowPanel: boolean;
  readonly centre: ReactNode;
  readonly mode: FrameMode;
  readonly row: PaneGroup;
  readonly sidebar: SidebarProps;
  readonly store: PreviewStore;
};

/** The row's first layout on a page without the panel: its pane starts shut, so no frame paints it open. */
const SHUT_PANEL = { panel: 0 } as const;

/**
 * The resizable row: rail, centre and (on desktop) the right dock. The dock
 * decides whether its pane shows; a maximized right dock fills the centre.
 * On desktop the right dock's pane stays in the row on every page, shut where
 * the page has no panel: a pane that left the row would make the library
 * rescale the others, and the sidebar would change width. A phone keeps the
 * same row with the centre alone (its rails are drawers), so the page keeps
 * its place when the server's desktop render gives way to the phone layout
 * after hydration.
 */
export const Row = ({
  allowPanel,
  centre,
  mode,
  row,
  sidebar,
  store,
}: RowProps) => {
  const dock = useDock();
  const phone = mode === "mobile";
  const maximized = allowPanel && dock.layout.maximized === "right";
  const panelPane = mode === "desktop";
  const withPanel = allowPanel && panelPane && !maximized;
  useDockSync({
    dockOpen: withPanel && dock.isOpen("right"),
    enabled: panelPane,
    group: row,
    id: "panel",
    setDockOpen: (open) => {
      if (withPanel) dock.setCollapsed("right", !open);
    },
  });
  return (
    <PaneGroupView
      className="min-h-0 flex-1"
      defaultLayout={withPanel ? undefined : SHUT_PANEL}
      group={row}
      orientation="horizontal"
    >
      {phone ? null : (
        <Pane
          className="bg-[oklch(var(--shell-rail-bg))]"
          group={row}
          id="rail"
        >
          <aside
            aria-label="Sidebar"
            className="h-full"
            id={RAIL_ID}
            inert={row.collapsed("rail")}
          >
            <FrameRail {...sidebar} />
          </aside>
        </Pane>
      )}
      {phone ? null : (
        <PaneHandle label="Resize the sidebar" orientation="vertical" />
      )}
      <Pane group={row} id="centre">
        <CentreCard closedLeft={row.collapsed("rail")} flat={phone}>
          {maximized ? <FrameDock dock="right" store={store} /> : centre}
        </CentreCard>
      </Pane>
      {withPanel ? (
        <PaneHandle label="Resize the panel" orientation="vertical" />
      ) : null}
      {panelPane ? (
        <Pane group={row} id="panel">
          {withPanel ? (
            <PanelCard>
              <FramePanel dock="right" store={store} />
            </PanelCard>
          ) : null}
        </Pane>
      ) : null}
    </PaneGroupView>
  );
};

export type Frame = ReturnType<typeof useFrame>;

/**
 * On a phone both docks are full-screen sheets: with both open, one shows
 * (the last opened) and its header switches to the other.
 */
const useSheets = (
  mode: FrameMode,
  open: { readonly bottom: boolean; readonly panel: boolean },
) => {
  const front = useFrontSheet(open);
  const both = mode === "mobile" && open.bottom && open.panel;
  const sheetOf = (sheet: "bottom" | "panel"): SheetState =>
    both
      ? {
          hidden: front.front !== sheet,
          onSwitch: () => {
            front.show(sheet === "bottom" ? "panel" : "bottom");
          },
        }
      : { hidden: false };
  return { bottom: sheetOf("bottom"), panel: sheetOf("panel") };
};

/** The rail keeps the person's width on every page (`RAIL_WIDTH_KEY`). */
const RAIL_PANE = { id: "rail", key: RAIL_WIDTH_KEY } as const;

/** The frame's state: the route, the mode, the panes, the overlays and the store. */
export const useFrame = () => {
  const segments = useShellSegments();
  const route = routeOfSegments(segments);
  useRememberAppPath(segments);
  const mode = useFrameMode();
  const overlay = useOverlay();
  const launcher = useLauncher();
  const dock = useDock();
  const local = useLocalData(route);
  // Renamed, archived and new Agents show everywhere the frame's data reaches.
  const { agents } = useAgentList();
  // Sessions an Undo toast holds (or that this page archived) leave every list at once.
  const hidden = useUndo()?.hidden;
  const drafts = useMemo(() => createDraftStore(), []);
  const column = useColumnGroup();
  const row = usePaneGroup({
    axis: "width",
    ids: rowPanesOf(mode),
    pinned: RAIL_PANE,
    storageKey: layoutKeyOf(mode),
  });
  const allowPanel = hasProjectPanel(route);
  const toggles = togglesOf({ allowPanel, dock, mode, overlay, row });
  useLayerHistory({ dock, mode, overlay, toggles });
  usePanelReveal({ dock, mode, overlay });
  const sheets = useSheets(mode, {
    bottom: toggles.bottomOpen,
    panel: toggles.panelOpen,
  });
  const store: PreviewStore = {
    ...local,
    data: withWorkspaceSuggestions(
      withAgentList(
        hidden === undefined ? local.data : withoutSessions(local.data, hidden),
        agents,
      ),
    ),
    drafts,
    openLauncher: launcher.openLauncher,
    panelOpen: toggles.panelOpen,
    route,
    togglePanel: toggles.togglePanel,
  };
  const actions = useFrameActions({ launcher, overlay, store, toggles });
  const sidebarContext = sidebarContextOf(segments);
  const backHref = useBackToAppHref(store);
  // In Settings, Esc goes back to the app when nothing else takes it.
  useEscapeTo(sidebarContext.kind === "settings" ? backHref : undefined);
  const sidebar: SidebarProps = { backHref, context: sidebarContext, store };
  return {
    actions,
    allowPanel,
    column,
    launcher,
    mode,
    overlay,
    row,
    sheets,
    sidebar,
    store,
    toggles,
  };
};
