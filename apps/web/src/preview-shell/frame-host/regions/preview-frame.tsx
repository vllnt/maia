"use client";

import { type ReactNode, Suspense } from "react";

import { ShellSlot } from "../../../slots";
import { useFitFrame } from "../../../viewport";
import { DEFAULT_WORKSPACE_ID } from "../..";
import { AttentionHost, UndoProvider, UndoToast } from "../../attention";
import { CustomizeHost } from "../../customize";
import { DockHost } from "../../dock";
import {
  FrameDrawer,
  type PreviewStore,
  PreviewStoreProvider,
  routeOfSegments,
  shownSessionIdOf,
  ToastSlotProvider,
  useShellBoot,
  useShellBuild,
  useShellChannel,
  useShellFailure,
  useShellStatus,
} from "../../frame";
import {
  BootPanel,
  CentreSkeleton,
  ErrorPanel,
  NotFoundPanel,
  ProjectRoutineForm,
  SignInPrompt,
  skeletonShapeOf,
} from "../../frame-pages";
import { useAddressChange, useShellSegments } from "../../navigation";
import { PageNode } from "../../node-switch";
import { AboutDialog, newSessionKeysOf } from "../../topbar";
import { ProjectPanelSync } from "../use-frame";
import { TopRow } from "../use-frame";
import { restoreFocus, useIsDesktopApp, useIsMac } from "../use-frame";

import {
  type Frame,
  FramePanel,
  FrameRail,
  Row,
  useFrame,
} from "./frame-parts";
import { CentreColumn, PANEL_ID, RAIL_ID } from "./regions";
import { ShortcutsSheet } from "./shortcuts-sheet";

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
