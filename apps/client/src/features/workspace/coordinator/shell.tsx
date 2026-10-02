import { type ReactNode, useReducer } from "react";

import type { WorkspaceScope } from "@maiaos/client-core/workspace-scope";
import { styled, Text, View } from "@tamagui/core";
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

const ChatColumn = styled(View, {
  flex: 1,
  minHeight: 0,
  minWidth: 0,
  name: "CoordinatorChat",
});

const WorkColumn = styled(View, {
  borderLeftColor: "$border",
  borderLeftWidth: 1,
  flex: 1,
  minHeight: 0,
  minWidth: 0,
  name: "CoordinatorWork",
});

const CompactBar = styled(View, {
  alignItems: "center",
  backgroundColor: "$background",
  flexDirection: "row",
  gap: "$space2",
  minHeight: "$commandDock",
  name: "CoordinatorCompactBar",
  paddingHorizontal: "$space4",
  paddingVertical: "$space2",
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

function CoordinatorChat({ children }: { readonly children: ReactNode }) {
  return (
    <ChatColumn role="region" {...semanticLabelProps("Coordinator chat")}>
      {children}
    </ChatColumn>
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

/** Wide layouts maximize the work panel; compact ones open it as a sheet. */
function WorkToggle({
  chrome,
  density,
  dispatch,
}: {
  readonly chrome: CoordinatorChromeState;
  readonly density: CoordinatorDensity;
  readonly dispatch: ChromeDispatch;
}) {
  if (density === "compact")
    return (
      <Button
        onPress={() => {
          dispatch({ type: "toggle-work" });
        }}
        variant={chrome.workOpen ? "secondary" : "ghost"}
      >
        Work
      </Button>
    );
  return (
    <Button
      onPress={() => {
        dispatch({ type: "toggle-work-maximized" });
      }}
      variant={chrome.workMaximized ? "secondary" : "ghost"}
    >
      {chrome.workMaximized ? "Restore chat" : "Maximize work"}
    </Button>
  );
}

/** Escape stays with the cockpit (back from a Session); the button closes. */
function WorkSheet({ onClose }: { readonly onClose: () => void }) {
  return (
    <CompactDrawer
      accessibilityLabel="Work"
      align="full"
      closeLabel="Close work"
      escapeCloses={false}
      onClose={onClose}
    >
      <View flex={1} minHeight={0} width="100%">
        <CockpitPanel />
      </View>
    </CompactDrawer>
  );
}

/** The wide work column; maximizing hides the chat without unmounting it. */
function WideWork({ dispatch }: { readonly dispatch: ChromeDispatch }) {
  return (
    <WorkColumn role="region" {...semanticLabelProps("Work")}>
      <CockpitPanel
        onToggleMaximized={() => {
          dispatch({ type: "toggle-work-maximized" });
        }}
      />
    </WorkColumn>
  );
}

type ChromeProps = {
  readonly chrome: CoordinatorChromeState;
  readonly contextLabel: string;
  readonly density: CoordinatorDensity;
  readonly dispatch: ChromeDispatch;
  readonly inspector: ReactNode;
  readonly sidebar: ReactNode;
};

function CoordinatorChrome({
  chrome,
  contextLabel,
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
        {density === "compact" ? (
          <Button
            onPress={() => {
              dispatch({ type: "toggle-sidebar" });
            }}
            variant="ghost"
          >
            Projects
          </Button>
        ) : undefined}
        <Text
          color="$mutedForeground"
          flex={1}
          fontSize="$caption"
          minWidth={0}
          numberOfLines={2}
        >
          {contextLabel}
        </Text>
        <WorkToggle chrome={chrome} density={density} dispatch={dispatch} />
        <Button
          onPress={() => {
            dispatch({ type: "toggle-inspector" });
          }}
          variant={chrome.inspectorOpen ? "secondary" : "ghost"}
        >
          Inspector
        </Button>
      </CompactBar>
      {density === "compact" && chrome.workOpen ? (
        <WorkSheet onClose={close} />
      ) : undefined}
      {density === "compact" && coordinatorSidebarVisible(density, chrome) ? (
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
        contextLabel={scope?.workspace.name ?? "No Workspace context"}
        density={density}
        dispatch={dispatch}
        inspector={inspector}
        sidebar={sidebar}
      />
      <ShellRow role="region" {...semanticLabelProps("Coordinator workspace")}>
        {density === "wide" && !chrome.workMaximized ? sidebar : undefined}
        <View
          display={density === "wide" && chrome.workMaximized ? "none" : "flex"}
          flex={1}
          minHeight={0}
          minWidth={0}
        >
          <CoordinatorChat>{children}</CoordinatorChat>
        </View>
        {density === "wide" ? <WideWork dispatch={dispatch} /> : undefined}
        {density === "wide" && coordinatorInspectorVisible(density, chrome)
          ? inspector
          : undefined}
      </ShellRow>
    </View>
  );
}
