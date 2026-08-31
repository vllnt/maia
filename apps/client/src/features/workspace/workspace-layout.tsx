import { useMemo, useState } from "react";

import { Text, View } from "@tamagui/core";
import type { LucideIcon } from "lucide-react-native";
import {
  Bot,
  FileDiff,
  MoreHorizontal,
  Plus,
  Terminal,
} from "lucide-react-native";
import type { Dispatch } from "react";
import { StyleSheet } from "react-native";

import { Button } from "../../ui/atoms/button";
import { IconButton } from "../../ui/atoms/icon-button";
import { ScrollSurface as ScrollView } from "../../ui/atoms/scroll-surface";
import { semanticLabelProps } from "../../ui/atoms/semantic-accessibility";
import {
  type ColorTokens,
  controlSize,
  space,
  type as typeTokens,
} from "../../ui/tokens";

import type { ProjectFixture, SessionFixture } from "./workspace-fixture";
import {
  getWorkbenchTabNavigationTarget,
  maxWorkspacePanes,
  maxWorkspaceTabs,
  type PaneSplitDirection,
  type WorkbenchLayoutNode,
  type WorkbenchPane,
  type WorkbenchTab,
  type WorkbenchTabNavigation,
  type WorkspaceAction,
  type WorkspaceState,
} from "./workspace-model";
import {
  PaneDivider,
  PaneDropTarget,
  type TabDragPayload,
  WorkbenchTabDragSource,
} from "./workspace-pane-drag";
import { TerminalWorkspace } from "./workspace-terminal";
import { WorkspaceReview, WorkspaceWorkbench } from "./workspace-workbench";

export type DesktopWorkbenchProps = {
  colors: ColorTokens;
  dispatch: Dispatch<WorkspaceAction>;
  project?: ProjectFixture;
  session?: SessionFixture;
  state: WorkspaceState;
};

export function DesktopWorkbench(props: DesktopWorkbenchProps) {
  const { colors } = props;
  const styles = useMemo(() => createStyles(colors), [colors]);
  return (
    <View {...semanticLabelProps("Main workbench")} style={styles.shell}>
      <WorkspacePaneGrid {...props} />
    </View>
  );
}

function WorkspacePaneGrid(props: DesktopWorkbenchProps) {
  const { colors, state } = props;
  const styles = useMemo(() => createStyles(colors), [colors]);
  const visibleLayout: WorkbenchLayoutNode =
    state.maximizedPaneId === undefined
      ? state.workbenchLayout
      : { kind: "pane", paneId: state.maximizedPaneId };
  return (
    <View {...semanticLabelProps("Workspace panes")} style={styles.paneGrid}>
      <WorkbenchPaneTree {...props} node={visibleLayout} />
    </View>
  );
}

function WorkbenchPaneTree({
  node,
  ...props
}: DesktopWorkbenchProps & { node: WorkbenchLayoutNode }) {
  const { dispatch, state } = props;
  if (node.kind === "pane") {
    const pane = state.workbenchPanes.find(
      (candidate) => candidate.id === node.paneId,
    );
    return pane === undefined ? null : (
      <WorkbenchPaneView {...props} pane={pane} />
    );
  }
  return (
    <View
      {...semanticLabelProps(`Pane split ${node.id}`)}
      style={[
        paneTreeStyles.split,
        node.axis === "horizontal"
          ? paneTreeStyles.horizontal
          : paneTreeStyles.vertical,
      ]}
    >
      <WeightedPaneChild weight={node.weights[0]}>
        <WorkbenchPaneTree {...props} node={node.children[0]} />
      </WeightedPaneChild>
      <PaneDivider
        axis={node.axis}
        onResize={(delta) => {
          dispatch({
            delta,
            splitId: node.id,
            type: "resize-workbench-split",
          });
        }}
        splitId={node.id}
      />
      <WeightedPaneChild weight={node.weights[1]}>
        <WorkbenchPaneTree {...props} node={node.children[1]} />
      </WeightedPaneChild>
    </View>
  );
}

function WeightedPaneChild({
  children,
  weight,
}: {
  children: React.ReactNode;
  weight: number;
}) {
  const style = useMemo(
    () => [paneTreeStyles.child, { flex: weight }],
    [weight],
  );
  return <View style={style}>{children}</View>;
}

function WorkbenchPaneView({
  pane,
  ...props
}: DesktopWorkbenchProps & {
  pane: WorkbenchPane;
}) {
  const { colors, dispatch, state } = props;
  const styles = useMemo(() => createStyles(colors), [colors]);
  const dropTab = (
    payload: TabDragPayload,
    placement: "center" | PaneSplitDirection,
  ) => {
    dispatch({
      ...payload,
      placement,
      targetPaneId: pane.id,
      type: "drop-workbench-tab",
    });
  };
  return (
    <PaneDropTarget
      accessibilityLabel={`Move tab to ${pane.id}`}
      allowSplit={state.workbenchPanes.length < maxWorkspacePanes}
      onDrop={dropTab}
      targetPaneId={pane.id}
    >
      <View
        {...semanticLabelProps(`Workspace ${pane.id}`)}
        onFocus={() => {
          if (state.activePaneId !== pane.id) {
            dispatch({ paneId: pane.id, type: "focus-workbench-pane" });
          }
        }}
        style={[
          styles.pane,
          state.activePaneId === pane.id && styles.paneActive,
        ]}
      >
        <WorkbenchTabs {...props} pane={pane} />
        <ActiveWorkbenchSurface
          {...props}
          pane={pane}
          tab={state.workbenchTabs.find(
            (candidate) => candidate.id === pane.activeTabId,
          )}
        />
      </View>
    </PaneDropTarget>
  );
}

const paneTreeStyles = StyleSheet.create({
  child: { minHeight: 0, minWidth: 0 },
  horizontal: { flexDirection: "row" },
  split: { flex: 1, minHeight: 0, minWidth: 0 },
  vertical: { flexDirection: "column" },
});

function WorkbenchTabs({
  colors,
  dispatch,
  pane,
  state,
}: Pick<DesktopWorkbenchProps, "colors" | "dispatch" | "state"> & {
  pane: WorkbenchPane;
}) {
  const styles = useMemo(() => createStyles(colors), [colors]);
  const [overflowOpen, setOverflowOpen] = useState(false);
  const maximized = state.maximizedPaneId === pane.id;
  const atPaneLimit = state.workbenchPanes.length >= maxWorkspacePanes;
  const atTabLimit = state.workbenchTabs.length >= maxWorkspaceTabs;
  const tabs = pane.tabIds.flatMap((tabId) => {
    const tab = state.workbenchTabs.find((candidate) => candidate.id === tabId);
    return tab === undefined ? [] : [tab];
  });
  return (
    <View
      {...semanticLabelProps("Workspace tab strip")}
      style={styles.paneToolbar}
    >
      <WorkbenchTabList
        colors={colors}
        dispatch={dispatch}
        pane={pane}
        styles={styles}
        tabs={tabs}
      />
      <WorkbenchTabActions
        atTabLimit={atTabLimit}
        colors={colors}
        dispatch={dispatch}
        onToggleOverflow={() => {
          setOverflowOpen((open) => !open);
        }}
        overflowOpen={overflowOpen}
        pane={pane}
        styles={styles}
      />
      {overflowOpen ? (
        <WorkbenchPaneOverflow
          atPaneLimit={atPaneLimit}
          atTabLimit={atTabLimit}
          dispatch={dispatch}
          maximized={maximized}
          onRequestClose={() => {
            setOverflowOpen(false);
          }}
          pane={pane}
          styles={styles}
        />
      ) : null}
    </View>
  );
}

function WorkbenchTabList({
  colors,
  dispatch,
  pane,
  styles,
  tabs,
}: Pick<DesktopWorkbenchProps, "colors" | "dispatch"> & {
  pane: WorkbenchPane;
  styles: ReturnType<typeof createStyles>;
  tabs: readonly WorkbenchTab[];
}) {
  return (
    <ScrollView
      accessibilityLabel={`Tabs in ${pane.id}`}
      contentContainerStyle={styles.workbenchTabList}
      horizontal
      role="tablist"
      showsHorizontalScrollIndicator={false}
      style={styles.paneTabScroll}
    >
      {tabs.map((tab) => (
        <WorkbenchTabButton
          colors={colors}
          key={tab.id}
          onClose={() => {
            dispatch({
              paneId: pane.id,
              tabId: tab.id,
              type: "close-workbench-tab",
            });
          }}
          onDrop={(payload) => {
            dispatch({
              ...payload,
              placement: "center",
              targetPaneId: pane.id,
              targetTabId: tab.id,
              type: "drop-workbench-tab",
            });
          }}
          onKeyboardNavigate={(direction) => {
            const tabId = getWorkbenchTabNavigationTarget(
              pane.tabIds,
              tab.id,
              direction,
            );
            if (tabId === undefined) return;
            dispatch({
              paneId: pane.id,
              tabId,
              type: "set-workbench-tab",
            });
          }}
          onPress={() => {
            dispatch({
              paneId: pane.id,
              tabId: tab.id,
              type: "set-workbench-tab",
            });
          }}
          paneId={pane.id}
          selected={pane.activeTabId === tab.id}
          tab={tab}
        />
      ))}
    </ScrollView>
  );
}

function WorkbenchTabActions({
  atTabLimit,
  colors,
  dispatch,
  onToggleOverflow,
  overflowOpen,
  pane,
  styles,
}: Pick<DesktopWorkbenchProps, "colors" | "dispatch"> & {
  atTabLimit: boolean;
  onToggleOverflow: () => void;
  overflowOpen: boolean;
  pane: WorkbenchPane;
  styles: ReturnType<typeof createStyles>;
}) {
  const iconColor = colors.mutedForeground;
  return (
    <>
      <IconButton
        disabled={atTabLimit}
        label={`New terminal in ${pane.id}`}
        onPress={() => {
          dispatch({ paneId: pane.id, type: "create-terminal-tab" });
        }}
        style={styles.paneToolbarButton}
      >
        <Plus color={iconColor} size={14} />
      </IconButton>
      <IconButton
        label={`${overflowOpen ? "Close" : "Open"} pane actions for ${pane.id}`}
        onPress={onToggleOverflow}
        style={styles.paneToolbarButton}
      >
        <MoreHorizontal color={iconColor} size={14} />
      </IconButton>
    </>
  );
}

function WorkbenchPaneOverflow({
  atPaneLimit,
  atTabLimit,
  dispatch,
  maximized,
  onRequestClose,
  pane,
  styles,
}: Pick<DesktopWorkbenchProps, "dispatch"> & {
  atPaneLimit: boolean;
  atTabLimit: boolean;
  maximized: boolean;
  onRequestClose: () => void;
  pane: WorkbenchPane;
  styles: ReturnType<typeof createStyles>;
}) {
  return (
    <View
      {...semanticLabelProps(`Pane actions for ${pane.id}`)}
      style={styles.paneOverflow}
    >
      <Button
        disabled={atPaneLimit || atTabLimit}
        onPress={() => {
          dispatch({
            direction: "right",
            paneId: pane.id,
            type: "create-terminal-split",
          });
          onRequestClose();
        }}
        variant="secondary"
      >
        Split right
      </Button>
      <Button
        disabled={atPaneLimit || atTabLimit}
        onPress={() => {
          dispatch({
            direction: "down",
            paneId: pane.id,
            type: "create-terminal-split",
          });
          onRequestClose();
        }}
        variant="secondary"
      >
        Split below
      </Button>
      <Button
        onPress={() => {
          dispatch({ paneId: pane.id, type: "toggle-maximized-pane" });
          onRequestClose();
        }}
        variant="secondary"
      >
        {maximized ? "Restore pane" : "Maximize pane"}
      </Button>
    </View>
  );
}

function WorkbenchTabButton({
  colors,
  onClose,
  onDrop,
  onKeyboardNavigate,
  onPress,
  paneId,
  selected,
  tab,
}: {
  colors: ColorTokens;
  onClose: () => void;
  onDrop: (payload: TabDragPayload) => void;
  onKeyboardNavigate: (direction: WorkbenchTabNavigation) => void;
  onPress: () => void;
  paneId: string;
  selected: boolean;
  tab: WorkbenchTab;
}) {
  const styles = useMemo(() => createStyles(colors), [colors]);
  const TabIcon: LucideIcon =
    tab.kind === "terminal" ? Terminal : tab.kind === "agent" ? Bot : FileDiff;
  return (
    <WorkbenchTabDragSource
      accessibilityLabel={tab.title}
      onClose={onClose}
      onDrop={onDrop}
      onKeyboardNavigate={onKeyboardNavigate}
      onPress={onPress}
      payload={{ sourcePaneId: paneId, tabId: tab.id }}
      selected={selected}
      style={[styles.workbenchTab, selected && styles.workbenchTabSelected]}
    >
      <TabIcon
        color={selected ? colors.terminalForeground : colors.terminalMuted}
        size={12}
      />
      <Text
        style={[
          styles.workbenchTabText,
          selected && styles.workbenchTabTextSelected,
        ]}
      >
        {tab.title}
      </Text>
    </WorkbenchTabDragSource>
  );
}

function ActiveWorkbenchSurface(
  props: DesktopWorkbenchProps & {
    pane: WorkbenchPane;
    tab?: WorkbenchTab;
  },
) {
  const { colors, dispatch, pane, state, tab } = props;
  const styles = useMemo(() => createStyles(colors), [colors]);
  switch (tab?.kind) {
    case "agent":
      return (
        <View
          {...semanticLabelProps("Agent workspace")}
          style={styles.activeSurface}
        >
          <WorkspaceWorkbench {...props} compact />
        </View>
      );
    case "diff":
      return (
        <ScrollView
          accessibilityLabel="Diff workspace surface"
          contentContainerStyle={styles.reviewSurface}
          style={styles.activeSurface}
        >
          <WorkspaceReview colors={colors} dispatch={dispatch} state={state} />
        </ScrollView>
      );
    case "terminal":
      return (
        <View style={styles.activeSurface}>
          <TerminalWorkspace
            active={state.activePaneId === pane.id}
            colors={colors}
            dispatch={dispatch}
            terminal={tab}
            terminalCreateFences={state.terminalCreateFences}
          />
        </View>
      );
    case undefined:
      return (
        <View
          {...semanticLabelProps("Empty workbench pane")}
          style={styles.emptyPane}
        >
          <Terminal color={colors.mutedForeground} size={22} />
          <Text style={styles.emptyPaneTitle}>No tabs in this pane</Text>
          <Text style={styles.emptyPaneDetail}>
            Create a terminal here or drag a tab into the pane.
          </Text>
          <Button
            disabled={state.workbenchTabs.length >= maxWorkspaceTabs}
            icon={Plus}
            onPress={() => {
              dispatch({ paneId: pane.id, type: "create-terminal-tab" });
            }}
            variant="secondary"
          >
            New terminal
          </Button>
        </View>
      );
  }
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
  return {
    ...createShellStyles(colors),
    ...createTabStyles(colors),
  };
}

function createShellStyles(colors: ColorTokens) {
  return StyleSheet.create({
    activeSurface: {
      backgroundColor: colors.background,
      flex: 1,
      minHeight: 0,
      minWidth: 0,
    },
    emptyPane: {
      alignItems: "center",
      backgroundColor: colors.background,
      flex: 1,
      gap: space.space2,
      justifyContent: "center",
      padding: space.space6,
    },
    emptyPaneDetail: {
      color: colors.mutedForeground,
      fontFamily: typeTokens.sans,
      fontSize: typeTokens.bodySmall,
      lineHeight: 20,
      marginBottom: space.space2,
      textAlign: "center",
    },
    emptyPaneTitle: {
      color: colors.foreground,
      fontFamily: typeTokens.sans,
      fontSize: typeTokens.body,
      fontWeight: "700",
      lineHeight: 22,
    },
    pane: {
      borderRightColor: colors.border,
      borderRightWidth: 1,
      flex: 1,
      minHeight: 0,
      minWidth: 0,
      position: "relative",
    },
    paneActive: { borderColor: colors.terminalAccent, borderWidth: 1 },
    paneGrid: {
      flex: 1,
      flexDirection: "row",
      minHeight: 0,
      minWidth: 0,
    },
    paneSplit: { flex: 1, minHeight: 0, minWidth: 0 },
    paneSplitHorizontal: { flexDirection: "row" },
    paneSplitVertical: { flexDirection: "column" },
    reviewSurface: { flexGrow: 1, padding: space.space4 },
    shell: {
      backgroundColor: colors.background,
      flex: 1,
      minHeight: 0,
      minWidth: 0,
    },
    surfaceRow: {
      flex: 1,
      flexDirection: "row",
      minHeight: 0,
      minWidth: 0,
    },
  });
}

function createTabStyles(colors: ColorTokens) {
  return StyleSheet.create({
    paneOverflow: {
      backgroundColor: colors.surfaceRaised,
      borderColor: colors.border,
      borderWidth: 1,
      gap: space.space1,
      padding: space.space2,
      position: "absolute",
      right: 2,
      top: controlSize.compact + 2,
      width: 168,
      zIndex: 20,
    },
    paneTabScroll: { flex: 1, minWidth: 0 },
    paneToolbar: {
      backgroundColor: colors.surfaceInset,
      borderBottomColor: colors.terminalSeparator,
      borderBottomWidth: 1,
      flexDirection: "row",
      height: controlSize.compact,
      maxHeight: controlSize.compact,
      overflow: "hidden",
      position: "relative",
    },
    paneToolbarButton: {
      borderLeftColor: colors.terminalSeparator,
      borderLeftWidth: 1,
      borderRadius: 0,
      height: controlSize.compact,
      minHeight: controlSize.compact,
      width: controlSize.compact,
    },
    workbenchTab: {
      alignItems: "center",
      borderBottomColor: "transparent",
      borderBottomWidth: 2,
      flexDirection: "row",
      gap: space.space1,
      height: controlSize.compact,
      minHeight: controlSize.compact,
      paddingLeft: space.space2,
      paddingRight: space.space1,
    },
    workbenchTabList: {
      height: controlSize.compact,
      minHeight: controlSize.compact,
    },
    workbenchTabSelected: {
      backgroundColor: colors.terminalBackground,
      borderBottomColor: colors.terminalAccent,
    },
    workbenchTabText: {
      color: colors.terminalMuted,
      fontFamily: typeTokens.sans,
      fontSize: typeTokens.caption,
      fontWeight: "600",
      lineHeight: 16,
    },
    workbenchTabTextSelected: { color: colors.terminalForeground },
  });
}
