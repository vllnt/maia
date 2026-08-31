import {
  type Dispatch,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";

import { Text, View } from "@tamagui/core";
import { StyleSheet } from "react-native";

import { useWorkspaceCommandShortcut } from "../../platform/use-workspace-command-shortcut";
import { Button } from "../../ui/atoms/button";
import { semanticLabelProps } from "../../ui/atoms/semantic-accessibility";
import {
  type ColorTokens,
  elevation,
  space,
  type as typeTokens,
} from "../../ui/tokens";

import { WorkspaceCommandLauncher } from "./workspace-command-launcher";
import type { ProjectFixture, SessionFixture } from "./workspace-fixture";
import { DesktopWorkbench } from "./workspace-layout";
import type { WorkspaceAction, WorkspaceState } from "./workspace-model";
import { getWorkbenchTabNavigationTarget } from "./workspace-pane-model";

export type DesktopWorkspaceShellProps = {
  colors: ColorTokens;
  dispatch: Dispatch<WorkspaceAction>;
  project?: ProjectFixture;
  session?: SessionFixture;
  state: WorkspaceState;
};

type UtilityOverlay = "inspector" | "shortcuts";

const focusActiveTerminal = (): void => {
  globalThis.dispatchEvent(new Event("maia:focus-active-terminal"));
};

export function DesktopWorkspaceShell(props: DesktopWorkspaceShellProps) {
  const { colors, dispatch, state } = props;
  const [commandLauncherOpen, setCommandLauncherOpen] = useState(false);
  const [utilityOverlay, setUtilityOverlay] = useState<UtilityOverlay>();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const toggleCommandLauncher = useCallback(() => {
    setUtilityOverlay(undefined);
    setCommandLauncherOpen((open) => !open);
  }, []);
  const closeCommandLauncher = useCallback(() => {
    setCommandLauncherOpen(false);
    focusActiveTerminal();
  }, []);
  const closeOverlays = useCallback(() => {
    setCommandLauncherOpen(false);
    setUtilityOverlay(undefined);
    focusActiveTerminal();
  }, []);
  useWorkspaceCommandShortcut(toggleCommandLauncher);
  useDesktopWorkspaceShortcuts({
    closeOverlays,
    commandLauncherOpen,
    dispatch,
    setUtilityOverlay,
    state,
    utilityOverlay,
  });
  return (
    <View style={styles.desktopShell}>
      <DesktopWorkbench {...props} />
      {utilityOverlay === undefined ? null : (
        <WorkspaceUtilityOverlay
          colors={colors}
          kind={utilityOverlay}
          onRequestClose={closeOverlays}
        />
      )}
      {commandLauncherOpen ? (
        <WorkspaceCommandLauncher
          colors={colors}
          dispatch={dispatch}
          onRequestClose={closeCommandLauncher}
          state={state}
        />
      ) : null}
    </View>
  );
}

type ShortcutInput = {
  closeOverlays: () => void;
  commandLauncherOpen: boolean;
  dispatch: Dispatch<WorkspaceAction>;
  setUtilityOverlay: React.Dispatch<
    React.SetStateAction<undefined | UtilityOverlay>
  >;
  state: WorkspaceState;
  utilityOverlay?: UtilityOverlay;
};

const activePane = (state: WorkspaceState) =>
  state.workbenchPanes.find((pane) => pane.id === state.activePaneId);

const navigateActiveTab = (
  input: ShortcutInput,
  direction: "next" | "previous",
): void => {
  const pane = activePane(input.state);
  if (pane?.activeTabId === undefined) return;
  const tabId = getWorkbenchTabNavigationTarget(
    pane.tabIds,
    pane.activeTabId,
    direction,
  );
  if (tabId !== undefined)
    input.dispatch({ paneId: pane.id, tabId, type: "set-workbench-tab" });
};

const dispatchTerminalShortcut = (
  input: ShortcutInput,
  event: KeyboardEvent,
): boolean => {
  const pane = activePane(input.state);
  if (pane === undefined) return false;
  const key = event.key.toLocaleLowerCase();
  const shortcut = `${event.shiftKey ? "shift+" : ""}${key}`;
  switch (shortcut) {
    case "t":
      input.dispatch({ paneId: pane.id, type: "create-terminal-tab" });
      break;
    case "w":
      if (pane.activeTabId !== undefined)
        input.dispatch({
          paneId: pane.id,
          tabId: pane.activeTabId,
          type: "close-workbench-tab",
        });
      break;
    case "\\":
      input.dispatch({
        direction: "right",
        paneId: pane.id,
        type: "create-terminal-split",
      });
      break;
    case "shift+\\":
      input.dispatch({
        direction: "down",
        paneId: pane.id,
        type: "create-terminal-split",
      });
      break;
    case "shift+[":
    case "shift+{":
      navigateActiveTab(input, "previous");
      break;
    case "shift+]":
    case "shift+}":
      navigateActiveTab(input, "next");
      break;
    case "j":
    case "shift+j":
      input.dispatch({
        direction: event.shiftKey ? "previous" : "next",
        type: "navigate-workbench-pane",
      });
      break;
    case "b":
      input.setUtilityOverlay((current) =>
        current === "shortcuts" ? undefined : "shortcuts",
      );
      break;
    case "i":
      input.setUtilityOverlay((current) =>
        current === "inspector" ? undefined : "inspector",
      );
      break;
    default:
      return false;
  }
  return true;
};

function useDesktopWorkspaceShortcuts(input: ShortcutInput): void {
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (input.commandLauncherOpen || input.utilityOverlay !== undefined)
          event.preventDefault();
        input.closeOverlays();
        return;
      }
      if (!event.metaKey || event.altKey) return;
      if (dispatchTerminalShortcut(input, event)) event.preventDefault();
    };
    globalThis.addEventListener("keydown", handleKeyDown);
    return () => {
      globalThis.removeEventListener("keydown", handleKeyDown);
    };
  }, [input]);
}

function WorkspaceUtilityOverlay({
  colors,
  kind,
  onRequestClose,
}: {
  colors: ColorTokens;
  kind: UtilityOverlay;
  onRequestClose: () => void;
}) {
  const styles = useMemo(() => createStyles(colors), [colors]);
  const inspector = kind === "inspector";
  return (
    <View
      {...semanticLabelProps(
        inspector ? "Terminal inspector overlay" : "Keyboard shortcuts overlay",
      )}
      style={[
        styles.utilityOverlay,
        inspector ? styles.utilityRight : styles.utilityLeft,
      ]}
    >
      <Text style={styles.utilityTitle}>
        {inspector ? "Terminal status" : "Keyboard"}
      </Text>
      <Text style={styles.utilityDetail}>
        {inspector
          ? "Transport presence does not verify a node connection or terminal session. Durable state remains node-owned and appears only after attach or create succeeds."
          : "⌘K commands · ⌘T new tab · ⌘W close · ⌘\\ split right · ⇧⌘\\ split below · ⇧⌘[ / ] tabs · ⌘J panes · Esc terminal focus"}
      </Text>
      <Button onPress={onRequestClose} variant="secondary">
        Close
      </Button>
    </View>
  );
}

const styleCache = new WeakMap<
  ColorTokens,
  ReturnType<typeof createUncachedStyles>
>();

function createStyles(colors: ColorTokens) {
  const cached = styleCache.get(colors);
  if (cached !== undefined) return cached;
  const styles = createUncachedStyles(colors);
  styleCache.set(colors, styles);
  return styles;
}

function createUncachedStyles(colors: ColorTokens) {
  return StyleSheet.create({
    desktopShell: {
      backgroundColor: colors.background,
      flex: 1,
      minHeight: 0,
      position: "relative",
    },
    utilityDetail: {
      color: colors.mutedForeground,
      fontFamily: typeTokens.sans,
      fontSize: 12,
      lineHeight: 18,
    },
    utilityLeft: { left: 0 },
    utilityOverlay: {
      backgroundColor: colors.surfaceRaised,
      borderColor: colors.border,
      borderWidth: 1,
      bottom: 0,
      boxShadow: elevation.overlay,
      gap: space.space3,
      padding: space.space4,
      position: "absolute",
      top: 0,
      width: 300,
      zIndex: 30,
    },
    utilityRight: { right: 0 },
    utilityTitle: {
      color: colors.foreground,
      fontFamily: typeTokens.sans,
      fontSize: 13,
      fontWeight: "700",
      lineHeight: 18,
    },
  });
}
