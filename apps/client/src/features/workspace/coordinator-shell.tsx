import { type ReactNode, useReducer } from "react";

import type { WorkspaceScope } from "@maiaos/client-core/workspace-scope";
import { styled, Text, View } from "@tamagui/core";
import { useWindowDimensions } from "react-native";

import { Button } from "../../ui/atoms/button";
import { semanticLabelProps } from "../../ui/atoms/semantic-accessibility";
import { ScopedModal as Modal } from "../../ui/molecules/scoped-modal";

import { CoordinatorInspector } from "./coordinator-inspector";
import {
  type CoordinatorChromeState,
  type CoordinatorDensity,
  coordinatorInspectorVisible,
  coordinatorSidebarVisible,
  createCoordinatorChromeState,
  type InspectorTabId,
  projectCoordinatorDensity,
  reduceCoordinatorChrome,
} from "./coordinator-layout-model";
import { CoordinatorSidebar } from "./coordinator-sidebar";
import {
  initialDemoAutomations,
  reduceDemoAutomations,
} from "./demo-automations-model";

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

const CompactBar = styled(View, {
  alignItems: "center",
  borderBottomColor: "$border",
  borderBottomWidth: 1,
  flexDirection: "row",
  gap: "$space2",
  name: "CoordinatorCompactBar",
  padding: "$space2",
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

function CompactDrawer({
  accessibilityLabel,
  align,
  children,
  closeLabel,
  onClose,
}: {
  readonly accessibilityLabel: string;
  readonly align: "end" | "start";
  readonly children: ReactNode;
  readonly closeLabel: string;
  readonly onClose: () => void;
}) {
  const dismiss = <View flex={1} />;
  const panel = (
    <View backgroundColor="$background" minWidth={0}>
      <Button onPress={onClose}>{closeLabel}</Button>
      {children}
    </View>
  );
  return (
    <Modal
      {...semanticLabelProps(accessibilityLabel)}
      animationType="fade"
      onRequestClose={onClose}
      transparent
      visible
    >
      <DrawerScrim>
        <View flex={1} flexDirection="row">
          {align === "start" ? panel : dismiss}
          {align === "start" ? dismiss : panel}
        </View>
      </DrawerScrim>
    </Modal>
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
        <Button
          onPress={() => {
            dispatch({ type: "toggle-inspector" });
          }}
          variant={chrome.inspectorOpen ? "secondary" : "ghost"}
        >
          Inspector
        </Button>
      </CompactBar>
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
        {density === "wide" ? sidebar : undefined}
        <CoordinatorChat>{children}</CoordinatorChat>
        {density === "wide" && coordinatorInspectorVisible(density, chrome)
          ? inspector
          : undefined}
      </ShellRow>
    </View>
  );
}
