"use client";

import { type ReactNode, Suspense, useMemo } from "react";

import { ShellSlot } from "../../../slots";
import { useFitFrame } from "../../../viewport";
import { DEFAULT_WORKSPACE_ID } from "../..";
import { useAgentList, withAgentList } from "../../agents";
import {
  AttentionHost,
  UndoProvider,
  UndoToast,
  useUndo,
  withoutSessions,
} from "../../attention";
import { createDraftStore } from "../../conversation";
import { CustomizeHost } from "../../customize";
import { DockHost, useDock } from "../../dock";
import {
  FrameDrawer,
  type FrameMode,
  hasProjectPanel,
  layoutKeyOf,
  Pane,
  type PaneGroup,
  PaneGroupView,
  PaneHandle,
  type PreviewStore,
  PreviewStoreProvider,
  RAIL_WIDTH_KEY,
  routeOfSegments,
  rowPanesOf,
  shownSessionIdOf,
  type SidebarContext,
  sidebarContextOf,
  ToastSlotProvider,
  useDockSync,
  usePaneGroup,
  useShellBoot,
  useShellBuild,
  useShellChannel,
  useShellFailure,
  useShellStatus,
  withWorkspaceSuggestions,
} from "../../frame";
import {
  BootPanel,
  CentreSkeleton,
  ErrorPanel,
  NotFoundPanel,
  PanelSkeleton,
  ProjectRoutineForm,
  RailSkeleton,
  SignInPrompt,
  skeletonShapeOf,
} from "../../frame-pages";
import { useAddressChange, useShellSegments } from "../../navigation";
import { PageNode } from "../../node-switch";
import { AboutDialog, newSessionKeysOf } from "../../topbar";
import { ProjectPanelSync } from "../use-frame";
import { TopRow } from "../use-frame";
import {
  restoreFocus,
  togglesOf,
  useFrameMode,
  useFrontSheet,
  useIsDesktopApp,
  useIsMac,
  useLayerHistory,
  useLocalData,
  useOverlay,
  usePanelReveal,
} from "../use-frame";

import {
  CentreCard,
  CentreColumn,
  FrameDock,
  PANEL_ID,
  PanelCard,
  RAIL_ID,
  type SheetState,
  useColumnGroup,
} from "./regions";
import { ShortcutsSheet } from "./shortcuts-sheet";
import {
  SidebarRegion,
  useBackToAppHref,
  useEscapeTo,
  useRememberAppPath,
} from "./sidebar";
import { useFrameActions, useLauncher } from "./use-actions";

/**
 * The centre before the Node's first answer: the page's shape while the
 * shell waits for the Node, the way to sign in when none signed the window in, and
 * the page itself once the Node answered. No page renders without its data.
 */
const CentreGate = ({
  children,
  store,
}: {
  readonly children: ReactNode;
  readonly store: PreviewStore;
}) => {
  const status = useShellStatus();
  const failure = useShellFailure();
  const boot = useShellBoot();
  const { data, route } = store;
  if (status === "ready") {
    if (
      route !== undefined &&
      "workspaceId" in route &&
      !(data.workspaces ?? []).some(({ id }) => id === route.workspaceId)
    )
      return route.workspaceId === DEFAULT_WORKSPACE_ID &&
        (data.workspaces?.length ?? 0) > 0 ? (
        <CentreSkeleton label="Opening your Workspace" />
      ) : (
        <NotFoundPanel homeHref="/preview" />
      );
    return children;
  }
  // A shell's window with no Node says how to start one, never "Waiting" forever.
  if (boot !== undefined) return <BootPanel boot={boot} />;
  if (status === "signed-out") return <SignInPrompt />;
  // Appearance edits this browser alone, even before an offline Node answers.
  if (
    route?.kind === "settings" &&
    route.section === "appearance" &&
    (status === "loading" || status === "failed")
  )
    return children;
  // A first read that failed says so: never an empty Workspace, never waiting
  // forever. A Node that does not answer leaves the Machine field to pick another.
  if (status === "failed" && failure !== undefined) {
    const { retry, text } = failure;
    return (
      <ErrorPanel line={text} onRetry={retry}>
        <PageNode />
      </ErrorPanel>
    );
  }
  return (
    <CentreSkeleton
      label="Waiting for the Node"
      shape={skeletonShapeOf(route)}
    />
  );
};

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
const FrameRail = (props: SidebarProps) => {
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
const FramePanel = (props: Parameters<typeof FrameDock>[0]) => {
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
const Row = ({ allowPanel, centre, mode, row, sidebar, store }: RowProps) => {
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

type Frame = ReturnType<typeof useFrame>;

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
const useFrame = () => {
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

/**
 * Shuts the sidebar drawer once a link in it changes the query alone, as an
 * Agent's settings parts do (`?tab=`); a new path shuts it already.
 */
const ShutOnAddress = ({ onShut }: { readonly onShut: () => void }) => {
  useAddressChange(onShut);
  return null;
};

/** The rail and the panel as drawers below their breakpoints. */
const Drawers = ({ frame }: { readonly frame: Frame }) => {
  const { mode, overlay, sheets, sidebar, store, toggles } = frame;
  const panelShown = toggles.panelOpen && !sheets.panel.hidden;
  return (
    <>
      {mode === "mobile" ? (
        <FrameDrawer
          id={RAIL_ID}
          label="Sidebar"
          onOpenChange={(open) => {
            overlay.setOverlay(open ? "rail-drawer" : undefined);
          }}
          open={toggles.railOpen}
          side="left"
        >
          <FrameRail {...sidebar} />
          <Suspense fallback={null}>
            <ShutOnAddress
              onShut={() => {
                if (overlay.overlay === "rail-drawer")
                  overlay.setOverlay(undefined);
              }}
            />
          </Suspense>
        </FrameDrawer>
      ) : null}
      {mode === "desktop" ? null : (
        <FrameDrawer
          id={PANEL_ID}
          label="Panel"
          onOpenChange={(open) => {
            if (!open) overlay.setOverlay(undefined);
          }}
          open={panelShown}
          side="right"
        >
          <FramePanel
            className="max-md:static"
            dock="right"
            // The drawer covers the bottom panel: a pane "+" shows there needs it shut.
            onOpenElsewhere={() => {
              toggles.togglePanel();
            }}
            store={store}
            {...(sheets.panel.onSwitch === undefined
              ? {}
              : { onSwitch: sheets.panel.onSwitch })}
          />
        </FrameDrawer>
      )}
    </>
  );
};

/** The drawers below their breakpoints, the launcher, the shortcut sheet and About. */
const Overlays = ({ frame }: { readonly frame: Frame }) => {
  const { actions, launcher, overlay, row, store } = frame;
  const isMac = useIsMac();
  const desktop = useIsDesktopApp();
  const channel = useShellChannel();
  const build = useShellBuild();
  const handleClose = () => {
    overlay.setOverlay(undefined);
  };
  return (
    <>
      <Drawers frame={frame} />
      <ShellSlot
        id="palette.command"
        props={{
          isMac,
          items: actions.launcherItems,
          mode: launcher.mode,
          onBack: () => {
            launcher.openLauncher("all");
          },
          onCloseAutoFocus: restoreFocus(launcher.returnFocus),
          onOpenChange: (open) => {
            launcher.setOpen(open);
          },
          onPick: actions.handlePick,
          open: launcher.open,
          projectIds: store.data.projects.map(({ id }) => id),
          recents: launcher.recents,
        }}
      />
      <ShortcutsSheet
        isMac={isMac}
        newSessionKeys={newSessionKeysOf(desktop)}
        onClose={handleClose}
        onCloseAutoFocus={restoreFocus(overlay.returnFocus)}
        open={overlay.overlay === "shortcuts"}
      />
      <AboutDialog
        build={build}
        channel={channel}
        onClose={handleClose}
        open={overlay.overlay === "about"}
      />
      <UndoToast />
      <CustomizeHost
        onRailWidth={(px, from) => {
          row.setPinnedWidth(px, from);
        }}
      />
    </>
  );
};

const FrameBody = ({ children }: { readonly children: ReactNode }) => {
  const frame = useFrame();
  const {
    actions,
    allowPanel,
    column,
    mode,
    row,
    sheets,
    sidebar,
    store,
    toggles,
  } = frame;
  const fit = useFitFrame<HTMLDivElement>();
  const centre = (
    <CentreColumn bottomSheet={sheets.bottom} column={column} store={store}>
      <CentreGate store={store}>{children}</CentreGate>
    </CentreColumn>
  );
  return (
    <PreviewStoreProvider store={store}>
      <div
        className="flex h-dvh flex-col overflow-hidden bg-[oklch(var(--shell-rail-bg))] pt-[env(safe-area-inset-top)] font-[family-name:var(--shell-font-sans)] text-[oklch(var(--shell-text-primary))]"
        ref={fit}
      >
        <TopRow
          run={actions.runCommand}
          shown={{
            bottom: toggles.bottomOpen,
            panel: toggles.panelOpen,
            rail: toggles.railOpen,
          }}
          store={store}
        />
        <Row
          allowPanel={allowPanel}
          centre={centre}
          mode={mode}
          row={row}
          sidebar={sidebar}
          store={store}
        />
      </div>
      <Overlays frame={frame} />
      <AttentionHost
        focused={
          store.route?.kind === "session" ? store.route.sessionId : undefined
        }
        go={actions.go}
      />
      <Suspense fallback={null}>
        <ProjectPanelSync
          {...(store.route === undefined ? {} : { route: store.route })}
        />
        {store.route !== undefined && "projectId" in store.route ? (
          <ProjectRoutineForm route={store.route} />
        ) : null}
      </Suspense>
    </PreviewStoreProvider>
  );
};

/**
 * The `/preview` frame: the top bar across the window, then the sidebar, the
 * page (above the bottom dock) and the right dock, each divider draggable.
 * Below 1100 px the right dock opens in a drawer; below 768 px the sidebar
 * does too. The URL names what the centre and the right dock show.
 */
export const PreviewFrame = ({
  children,
}: {
  readonly children: ReactNode;
}) => {
  // The dock sits above the frame's store, so it reads the page's Session from the address itself.
  const sessionId = shownSessionIdOf(routeOfSegments(useShellSegments()));
  return (
    <DockHost {...(sessionId === undefined ? {} : { sessionId })}>
      <ToastSlotProvider>
        <UndoProvider>
          <FrameBody>{children}</FrameBody>
        </UndoProvider>
      </ToastSlotProvider>
    </DockHost>
  );
};
