import { type Dispatch, useMemo, useReducer } from "react";

import { Text, View } from "@tamagui/core";
import {
  FileDiff,
  FolderGit2,
  MessageSquare,
  Sparkles,
  Terminal,
} from "lucide-react-native";
import { StyleSheet, useWindowDimensions } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { Heading } from "../../ui/atoms/heading";
import { InteractiveFrame } from "../../ui/atoms/interactive-frame";
import { ScrollSurface as ScrollView } from "../../ui/atoms/scroll-surface";
import { semanticLabelProps } from "../../ui/atoms/semantic-accessibility";
import { useMaiaThemeColors } from "../../ui/design-system-provider";
import { useReducedMotion } from "../../ui/hooks/use-reduced-motion";
import {
  type ColorTokens,
  desktopMinWidth,
  icon,
  radius,
  space,
  type as typeTokens,
} from "../../ui/tokens";

import { DesktopWorkspaceShell } from "./workspace-desktop-shell";
import {
  type ProjectFixture,
  prototypeFixture,
  type SessionFixture,
} from "./workspace-fixture";
import { useWorkspaceFixtureStream } from "./workspace-fixture-stream";
import {
  createWorkspaceState,
  getSelectedProject,
  getSelectedSession,
  type MobileTab,
  type WorkspaceAction,
  workspaceReducer,
  type WorkspaceState,
} from "./workspace-model";
import { MobileProjectPicker } from "./workspace-navigation";
import { MobileTerminal } from "./workspace-terminal";
import { WorkspaceReview, WorkspaceWorkbench } from "./workspace-workbench";

export function ClientPrototype() {
  const colors = useMaiaThemeColors();
  const { width } = useWindowDimensions();
  const [state, dispatch] = useReducer(
    workspaceReducer,
    prototypeFixture,
    createWorkspaceState,
  );
  const reducedMotion = useReducedMotion();
  const selectedProject = getSelectedProject(state);
  const selectedSession = getSelectedSession(state);
  const styles = useMemo(() => createStyles(colors), [colors]);
  useWorkspaceFixtureStream(state, dispatch, reducedMotion);

  return (
    <SafeAreaView style={styles.safeArea}>
      {width >= desktopMinWidth ? (
        <DesktopWorkspaceShell
          colors={colors}
          dispatch={dispatch}
          project={selectedProject}
          session={selectedSession}
          state={state}
        />
      ) : (
        <MobileWorkspace
          colors={colors}
          dispatch={dispatch}
          project={selectedProject}
          session={selectedSession}
          state={state}
        />
      )}
    </SafeAreaView>
  );
}

type WorkspaceViewProps = {
  colors: ColorTokens;
  dispatch: Dispatch<WorkspaceAction>;
  project?: ProjectFixture;
  session?: SessionFixture;
  state: WorkspaceState;
};

function MobileWorkspace(props: WorkspaceViewProps) {
  const { colors, dispatch, project, session, state } = props;
  const styles = useMemo(() => createStyles(colors), [colors]);
  const terminal = state.workbenchTabs.find(
    (candidate) => candidate.kind === "terminal",
  );
  return (
    <View style={styles.mobileShell}>
      <View style={styles.mobileTopBar}>
        <View style={styles.mobileBrandMark}>
          <Sparkles color={colors.primaryForeground} size={15} />
        </View>
        <Heading level={1} style={styles.mobileBrand}>
          Maia
        </Heading>
        <View style={styles.mobileContext}>
          <Text numberOfLines={1} style={styles.mobileContextProject}>
            {project?.name ?? "No project"}
          </Text>
          <Text numberOfLines={1} style={styles.mobileContextSession}>
            {session?.title ?? "No session"}
          </Text>
        </View>
      </View>
      <View style={styles.mobileBody}>
        {state.mobileTab === "projects" ? (
          <MobileProjectPicker
            colors={colors}
            dispatch={dispatch}
            state={state}
          />
        ) : null}
        {state.mobileTab === "work" ? (
          <WorkspaceWorkbench {...props} compact />
        ) : null}
        {state.mobileTab === "review" ? (
          <ScrollView contentContainerStyle={styles.mobileReviewScroll}>
            <WorkspaceReview
              colors={colors}
              dispatch={dispatch}
              state={state}
            />
          </ScrollView>
        ) : null}
        {state.mobileTab === "terminal" && terminal !== undefined ? (
          <MobileTerminal
            colors={colors}
            dispatch={dispatch}
            terminal={terminal}
            terminalCreateFences={state.terminalCreateFences}
          />
        ) : null}
      </View>
      <MobileTabBar colors={colors} dispatch={dispatch} state={state} />
    </View>
  );
}

function MobileTabBar({
  colors,
  dispatch,
  state,
}: Pick<WorkspaceViewProps, "colors" | "dispatch" | "state">) {
  const styles = useMemo(() => createStyles(colors), [colors]);
  const tabs: readonly {
    icon: typeof FolderGit2;
    label: string;
    value: MobileTab;
  }[] = [
    { icon: FolderGit2, label: "Projects", value: "projects" },
    { icon: MessageSquare, label: "Work", value: "work" },
    { icon: FileDiff, label: "Review", value: "review" },
    { icon: Terminal, label: "Terminal", value: "terminal" },
  ];

  return (
    <View
      {...semanticLabelProps("Primary")}
      role="tablist"
      style={styles.mobileTabs}
    >
      {tabs.map((tab) => {
        const selected = state.mobileTab === tab.value;
        const Icon = tab.icon;
        return (
          <InteractiveFrame
            key={tab.value}
            label={tab.label}
            onPress={() => {
              dispatch({ tab: tab.value, type: "set-mobile-tab" });
            }}
            role="tab"
            selected={selected}
            style={({ pressed }) => [
              styles.mobileTab,
              pressed && styles.pressed,
            ]}
          >
            {() => (
              <>
                <Icon
                  color={selected ? colors.foreground : colors.mutedForeground}
                  size={icon.default}
                />
                <Text
                  style={[
                    styles.mobileTabLabel,
                    selected && styles.mobileTabLabelSelected,
                  ]}
                >
                  {tab.label}
                </Text>
              </>
            )}
          </InteractiveFrame>
        );
      })}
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
  return {
    ...createDesktopStyles(colors),
    ...createMobileHeaderStyles(colors),
    ...createMobileNavigationStyles(colors),
  };
}

function createDesktopStyles(colors: ColorTokens) {
  return StyleSheet.create({
    focused: { borderColor: colors.focusRing, borderWidth: 2 },
    pressed: { opacity: 0.7 },
    safeArea: { backgroundColor: colors.background, flex: 1 },
  });
}

function createMobileHeaderStyles(colors: ColorTokens) {
  return StyleSheet.create({
    mobileBody: { flex: 1, minHeight: 0 },
    mobileBrand: {
      color: colors.foreground,
      fontFamily: typeTokens.sans,
      fontSize: typeTokens.body,
      fontWeight: "700",
      lineHeight: 22,
    },
    mobileBrandMark: {
      alignItems: "center",
      backgroundColor: colors.primary,
      borderRadius: radius.md,
      height: 28,
      justifyContent: "center",
      width: 28,
    },
    mobileContext: { alignItems: "flex-end", flex: 1, minWidth: 0 },
    mobileContextProject: {
      color: colors.foreground,
      fontFamily: typeTokens.sans,
      fontSize: typeTokens.caption,
      fontWeight: "600",
      lineHeight: 16,
      maxWidth: 180,
    },
    mobileContextSession: {
      color: colors.mutedForeground,
      fontFamily: typeTokens.sans,
      fontSize: 11,
      lineHeight: 14,
      maxWidth: 180,
    },
    mobileTopBar: {
      alignItems: "center",
      backgroundColor: colors.surfaceRaised,
      borderBottomColor: colors.border,
      borderBottomWidth: 1,
      flexDirection: "row",
      gap: space.space2,
      minHeight: 54,
      paddingHorizontal: space.space3,
    },
  });
}

function createMobileNavigationStyles(colors: ColorTokens) {
  return StyleSheet.create({
    mobileReviewScroll: { flexGrow: 1, paddingBottom: space.space12 },
    mobileShell: { backgroundColor: colors.background, flex: 1, minHeight: 0 },
    mobileTab: {
      alignItems: "center",
      borderColor: "transparent",
      borderRadius: radius.md,
      borderWidth: 1,
      flex: 1,
      gap: 2,
      justifyContent: "center",
      minHeight: 50,
    },
    mobileTabLabel: {
      color: colors.mutedForeground,
      fontFamily: typeTokens.sans,
      fontSize: 10,
      fontWeight: "600",
      lineHeight: 13,
    },
    mobileTabLabelSelected: { color: colors.foreground },
    mobileTabs: {
      backgroundColor: colors.surfaceRaised,
      borderTopColor: colors.border,
      borderTopWidth: 1,
      flexDirection: "row",
      minHeight: 58,
      paddingHorizontal: space.space2,
      paddingVertical: space.space1,
    },
  });
}
