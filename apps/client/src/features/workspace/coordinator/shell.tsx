import { type ReactNode, useReducer } from "react";

import type { WorkspaceScope } from "@maiaos/client-core/workspace-scope";
import { styled, View } from "@tamagui/core";
import { useWindowDimensions } from "react-native";

import { Button, IconButton, semanticLabelProps } from "../../../ui/atoms";
import { ScopedModal as Modal } from "../../../ui/molecules";
import { CockpitPanel } from "../../cockpit";
import {
  initialDemoAutomations,
  reduceDemoAutomations,
} from "../demo-automations";

import { CoordinatorInspector } from "./inspector";
import {
  type CoordinatorChromeState,
  type CoordinatorDensity,
  coordinatorInspectorVisible,
  coordinatorSidebarVisible,
  createCoordinatorChromeState,
  type InspectorTabId,
  projectCoordinatorDensity,
  reduceCoordinatorChrome,
} from "./layout-model";
import { CoordinatorSidebar } from "./sidebar";

const ShellRow = styled(View, {
  flex: 1,
  flexDirection: "row",
  minHeight: 0,
  minWidth: 0,
  name: "CoordinatorShellRow",
});

/** The voice coordinator's width beside the cockpit on wide layouts. */
const VOICE_COLUMN_WIDTH = 420;

const CompactBar = styled(View, {
  alignItems: "center",
  backgroundColor: "$background",
  flexDirection: "row",
  gap: "$space2",
  justifyContent: "flex-end",
  name: "CoordinatorCompactBar",
  paddingHorizontal: "$space4",
  paddingTop: "$space2",
});

const DrawerScrim = styled(View, {
  backgroundColor: "$overlayScrim",
  bottom: 0,
  left: 0,
  position: "absolute",
  right: 0,
  top: 0,
});

type ShellProps = {
  readonly children: ReactNode;
  readonly onSelectFocus?: (projectId: string, repositoryId: string) => void;
  readonly scope?: WorkspaceScope;
};

type ChromeDispatch = (
  action: Parameters<typeof reduceCoordinatorChrome>[1],
) => void;

/**
 * The voice coordinator: beside the cockpit when wide, over it when
 * compact. Closed, it stays mounted and hidden, so a running voice Session
 * and its scope-keyed conversation survive.
 */
function CoordinatorChat({
  children,
  density,
  open,
}: {
  readonly children: ReactNode;
  readonly density: CoordinatorDensity;
  readonly open: boolean;
}) {
  const wide = density === "wide";
  return (
    <View
      backgroundColor="$background"
      borderLeftColor="$border"
      borderLeftWidth={wide ? 1 : 0}
      bottom={wide ? undefined : 0}
      display={open ? "flex" : "none"}
      left={wide ? undefined : 0}
      minHeight={0}
      position={wide ? "relative" : "absolute"}
      right={wide ? undefined : 0}
      role="region"
      top={wide ? undefined : 0}
      width={wide ? VOICE_COLUMN_WIDTH : undefined}
      {...semanticLabelProps("Coordinator chat")}
    >
      {children}
    </View>
  );
}

const ignoreEscape = (): undefined => undefined;

function CompactDrawer({
  accessibilityLabel,
  align,
  children,
  closeLabel,
  escapeCloses = true,
  onClose,
}: {
  readonly accessibilityLabel: string;
  readonly align: "end" | "full" | "start";
  readonly children: ReactNode;
  readonly closeLabel: string;
  readonly escapeCloses?: boolean;
  readonly onClose: () => void;
}) {
  const dismiss = <View flex={1} />;
  const panel = (
    <View
      backgroundColor="$background"
      flex={align === "full" ? 1 : undefined}
      minWidth={0}
    >
      <View
        alignItems="flex-end"
        paddingHorizontal="$space4"
        paddingTop="$space2"
      >
        <IconButton
          glyph="x"
          label={closeLabel}
          onPress={onClose}
          variant="surface"
        />
      </View>
      {children}
    </View>
  );
  return (
    <Modal
      {...semanticLabelProps(accessibilityLabel)}
      animationType="fade"
      onRequestClose={escapeCloses ? onClose : ignoreEscape}
      transparent
      visible
    >
      <DrawerScrim>
        <View flex={1} flexDirection="row">
          {align === "end" ? dismiss : panel}
          {align === "start" ? dismiss : undefined}
          {align === "end" ? panel : undefined}
        </View>
      </DrawerScrim>
    </Modal>
  );
}

type ChromeProps = {
  readonly chrome: CoordinatorChromeState;
  readonly density: CoordinatorDensity;
  readonly dispatch: ChromeDispatch;
  readonly inspector: ReactNode;
  readonly sidebar: ReactNode;
};

/**
 * Projects, voice and the inspector, as small controls above the cockpit;
 * Projects and the inspector open as drawers.
 */
function CoordinatorChrome({
  chrome,
  density,
  dispatch,
  inspector,
  sidebar,
}: ChromeProps) {
  const close = () => {
    dispatch({ type: "close-drawers" });
  };
  return (
    <View>
      <CompactBar>
        <Button
          onPress={() => {
            dispatch({ type: "toggle-sidebar" });
          }}
          size="compact"
          variant="ghost"
        >
          Projects
        </Button>
        <Button
          onPress={() => {
            dispatch({ type: "toggle-voice" });
          }}
          pressed={chrome.voiceOpen}
          size="compact"
          variant={chrome.voiceOpen ? "secondary" : "ghost"}
        >
          {chrome.voiceOpen ? "Hide voice" : "Voice"}
        </Button>
        <Button
          onPress={() => {
            dispatch({ type: "toggle-inspector" });
          }}
          size="compact"
          variant={chrome.inspectorOpen ? "secondary" : "ghost"}
        >
          Inspector
        </Button>
      </CompactBar>
      {coordinatorSidebarVisible(density, chrome) ? (
        <CompactDrawer
          accessibilityLabel="Projects and workspaces"
          align="start"
          closeLabel="Close projects"
          onClose={close}
        >
          {sidebar}
        </CompactDrawer>
      ) : undefined}
      {density === "compact" && coordinatorInspectorVisible(density, chrome) ? (
        <CompactDrawer
          accessibilityLabel="Project and Workspace inspector"
          align="end"
          closeLabel="Close inspector"
          onClose={close}
        >
          {inspector}
        </CompactDrawer>
      ) : undefined}
    </View>
  );
}

export function CoordinatorShell({
  children,
  onSelectFocus,
  scope,
}: ShellProps) {
  const [automations, dispatchAutomations] = useReducer(
    reduceDemoAutomations,
    initialDemoAutomations,
  );
  const { width } = useWindowDimensions();
  const density = projectCoordinatorDensity(width);
  const [chrome, dispatch] = useReducer(
    reduceCoordinatorChrome,
    density,
    createCoordinatorChromeState,
  );
  const sidebar = (
    <CoordinatorSidebar
      onSelectFocus={onSelectFocus}
      scope={scope}
      width={Math.min(292, width)}
    />
  );
  const inspector = (
    <CoordinatorInspector
      automations={automations}
      dispatchAutomations={dispatchAutomations}
      onSelectSection={(section) => {
        dispatch({ section, type: "set-inspector-section" });
      }}
      onSelectTab={(tab: InspectorTabId) => {
        dispatch({ tab, type: "set-inspector-tab" });
      }}
      scope={scope}
      section={chrome.inspectorSection}
      tab={chrome.inspectorTab}
      width={Math.min(300, width)}
    />
  );
  // Presentation changes must not replace the scope-keyed conversation owner.
  return (
    <View flex={1} minHeight={0} minWidth={0}>
      <CoordinatorChrome
        chrome={chrome}
        density={density}
        dispatch={dispatch}
        inspector={inspector}
        sidebar={sidebar}
      />
      <ShellRow role="region" {...semanticLabelProps("Coordinator workspace")}>
        <View
          flex={1}
          minHeight={0}
          minWidth={0}
          role="region"
          {...semanticLabelProps("Work")}
        >
          <CockpitPanel />
        </View>
        <CoordinatorChat density={density} open={chrome.voiceOpen}>
          {children}
        </CoordinatorChat>
        {density === "wide" && coordinatorInspectorVisible(density, chrome)
          ? inspector
          : undefined}
      </ShellRow>
    </View>
  );
}
