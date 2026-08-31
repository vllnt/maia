import { useMemo } from "react";

import { Text, View } from "@tamagui/core";
import {
  FolderGit2,
  GitBranch,
  MessageSquare,
  Plus,
  Search,
  Settings,
  Sparkles,
} from "lucide-react-native";
import { StyleSheet } from "react-native";

import { Heading } from "../../ui/atoms/heading";
import { IconButton } from "../../ui/atoms/icon-button";
import { InteractiveFrame } from "../../ui/atoms/interactive-frame";
import { ScrollSurface as ScrollView } from "../../ui/atoms/scroll-surface";
import { semanticLabelProps } from "../../ui/atoms/semantic-accessibility";
import {
  type ColorTokens,
  icon,
  radius,
  space,
  type as typeTokens,
} from "../../ui/tokens";

import {
  type ProjectFixture,
  prototypeFixture,
  type SessionFixture,
} from "./workspace-fixture";
import type { WorkspaceAction, WorkspaceState } from "./workspace-model";

type NavigationStateProps = {
  colors: ColorTokens;
  dispatch: React.Dispatch<WorkspaceAction>;
  state: WorkspaceState;
};

type NavigationProps = NavigationStateProps & {
  onOpenCommandLauncher: () => void;
  width: number;
};

export function WorkspaceNavigation({
  colors,
  dispatch,
  onOpenCommandLauncher,
  state,
  width,
}: NavigationProps) {
  const styles = useMemo(() => createStyles(colors), [colors]);
  const sidebarSize = useMemo(
    () => ({ maxWidth: width, minWidth: width, width }),
    [width],
  );

  return (
    <View
      {...semanticLabelProps("Workspace navigation sidebar")}
      style={[styles.sidebar, sidebarSize]}
    >
      <View style={styles.brandRow}>
        <View style={styles.brandMark}>
          <Sparkles color={colors.primaryForeground} size={15} />
        </View>
        <Heading level={1} style={styles.brandName}>
          Maia
        </Heading>
        <IconButton
          label="Open command launcher"
          onPress={onOpenCommandLauncher}
        >
          <Search color={colors.mutedForeground} size={icon.default} />
        </IconButton>
        <IconButton label="New session">
          <Plus color={colors.mutedForeground} size={icon.default} />
        </IconButton>
      </View>

      <ScrollView
        accessibilityLabel="Projects"
        contentContainerStyle={styles.navigationContent}
        role="navigation"
      >
        <Text style={styles.sectionLabel}>Workspaces</Text>
        {prototypeFixture.projects.map((project) => (
          <ProjectGroup
            colors={colors}
            dispatch={dispatch}
            key={project.id}
            project={project}
            selectedProjectId={state.selectedProjectId}
            selectedSessionId={state.selectedSessionId}
          />
        ))}
      </ScrollView>

      <View style={styles.sidebarFooter}>
        <View style={styles.nodeStatus}>
          <View style={styles.readyDot} />
          <View style={styles.nodeCopy}>
            <Text style={styles.nodeTitle}>Local node fixture</Text>
            <Text style={styles.nodeDetail}>Synthetic · 14 ms</Text>
          </View>
        </View>
        <IconButton label="Settings">
          <Settings color={colors.mutedForeground} size={icon.default} />
        </IconButton>
      </View>
    </View>
  );
}

function ProjectGroup({
  colors,
  dispatch,
  project,
  selectedProjectId,
  selectedSessionId,
}: {
  colors: ColorTokens;
  dispatch: React.Dispatch<WorkspaceAction>;
  project: ProjectFixture;
  selectedProjectId: string;
  selectedSessionId?: string;
}) {
  const styles = useMemo(() => createStyles(colors), [colors]);
  const selected = project.id === selectedProjectId;

  return (
    <View style={styles.projectGroup}>
      <NavigationRow
        colors={colors}
        label={project.name}
        meta={project.sessions.length === 0 ? "Empty" : undefined}
        onPress={() => {
          dispatch({ projectId: project.id, type: "select-project" });
        }}
        selected={selected}
      >
        <FolderGit2
          color={selected ? colors.foreground : colors.mutedForeground}
          size={icon.default}
        />
      </NavigationRow>
      {selected ? (
        <View
          {...semanticLabelProps("Sessions")}
          role="navigation"
          style={styles.sessionList}
        >
          {project.sessions.length === 0 ? (
            <Text style={styles.emptySessions}>No fixture sessions</Text>
          ) : (
            project.sessions.map((session) => (
              <SessionRow
                colors={colors}
                dispatch={dispatch}
                key={session.id}
                selected={session.id === selectedSessionId}
                session={session}
              />
            ))
          )}
        </View>
      ) : null}
    </View>
  );
}

function SessionRow({
  colors,
  dispatch,
  selected,
  session,
}: {
  colors: ColorTokens;
  dispatch: React.Dispatch<WorkspaceAction>;
  selected: boolean;
  session: SessionFixture;
}) {
  const styles = useMemo(() => createStyles(colors), [colors]);

  return (
    <InteractiveFrame
      label={`${session.title}, ${statusLabel(session.status)}`}
      onPress={() => {
        dispatch({ sessionId: session.id, type: "select-session" });
      }}
      selected={selected}
      style={({ pressed }) => [
        styles.sessionRow,
        selected && styles.selectedRow,
        pressed && styles.pressed,
      ]}
    >
      {() => (
        <>
          <MessageSquare
            color={selected ? colors.foreground : colors.mutedForeground}
            size={14}
          />
          <View style={styles.sessionCopy}>
            <View style={styles.sessionTitleRow}>
              <Text numberOfLines={1} style={styles.sessionTitle}>
                {session.title}
              </Text>
              {session.unread ? <View style={styles.unreadDot} /> : null}
            </View>
            <View style={styles.branchRow}>
              <GitBranch color={colors.mutedForeground} size={11} />
              <Text numberOfLines={1} style={styles.sessionMeta}>
                {session.branch} · {session.runtime}
              </Text>
            </View>
          </View>
        </>
      )}
    </InteractiveFrame>
  );
}

export function MobileProjectPicker({
  colors,
  dispatch,
  state,
}: NavigationStateProps) {
  const styles = useMemo(() => createStyles(colors), [colors]);

  return (
    <ScrollView contentContainerStyle={styles.mobilePicker}>
      <Heading level={1} style={styles.mobileHeading}>
        Projects
      </Heading>
      <Text style={styles.mobileIntro}>
        Select a synthetic workspace and session. The node remains the future
        source of truth.
      </Text>
      {prototypeFixture.projects.map((project) => {
        const selected = project.id === state.selectedProjectId;
        return (
          <View key={project.id} style={styles.mobileProjectCard}>
            <NavigationRow
              colors={colors}
              label={project.name}
              meta={project.path}
              onPress={() => {
                dispatch({ projectId: project.id, type: "select-project" });
              }}
              selected={selected}
            >
              <FolderGit2 color={colors.mutedForeground} size={icon.default} />
            </NavigationRow>
            {selected
              ? project.sessions.map((session) => (
                  <SessionRow
                    colors={colors}
                    dispatch={dispatch}
                    key={session.id}
                    selected={session.id === state.selectedSessionId}
                    session={session}
                  />
                ))
              : null}
          </View>
        );
      })}
    </ScrollView>
  );
}

function NavigationRow({
  children,
  colors,
  label,
  meta,
  onPress,
  selected,
}: {
  children: React.ReactNode;
  colors: ColorTokens;
  label: string;
  meta?: string;
  onPress: () => void;
  selected: boolean;
}) {
  const styles = useMemo(() => createStyles(colors), [colors]);

  return (
    <InteractiveFrame
      label={meta === undefined ? label : `${label}, ${meta}`}
      onPress={onPress}
      selected={selected}
      style={({ pressed }) => [
        styles.navigationRow,
        selected && styles.selectedRow,
        pressed && styles.pressed,
      ]}
    >
      {() => (
        <>
          {children}
          <Text numberOfLines={1} style={styles.navigationLabel}>
            {label}
          </Text>
          {meta === undefined ? null : (
            <Text numberOfLines={1} style={styles.navigationMeta}>
              {meta}
            </Text>
          )}
        </>
      )}
    </InteractiveFrame>
  );
}

function statusLabel(status: SessionFixture["status"]) {
  switch (status) {
    case "complete":
      return "Complete";
    case "interrupted":
      return "Interrupted";
    case "streaming":
      return "Streaming";
    case "waiting":
      return "Waiting";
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
    ...createBrandStyles(colors),
    ...createMobileStyles(colors),
    ...createNavigationRowStyles(colors),
    ...createNavigationStateStyles(colors),
    ...createNodeStyles(colors),
    ...createSessionStyles(colors),
    ...createSidebarStyles(colors),
  };
}

function createBrandStyles(colors: ColorTokens) {
  return StyleSheet.create({
    branchRow: {
      alignItems: "center",
      flexDirection: "row",
      gap: space.space1,
    },
    brandMark: {
      alignItems: "center",
      backgroundColor: colors.primary,
      borderRadius: radius.md,
      height: 28,
      justifyContent: "center",
      width: 28,
    },
    brandName: {
      color: colors.foreground,
      flex: 1,
      fontFamily: typeTokens.sans,
      fontSize: typeTokens.body,
      fontWeight: "700",
      lineHeight: 22,
    },
    brandRow: {
      alignItems: "center",
      borderBottomColor: colors.border,
      borderBottomWidth: 1,
      flexDirection: "row",
      gap: space.space2,
      minHeight: 56,
      paddingHorizontal: space.space3,
    },
    emptySessions: {
      color: colors.mutedForeground,
      fontFamily: typeTokens.sans,
      fontSize: typeTokens.caption,
      paddingHorizontal: space.space4,
      paddingVertical: space.space2,
    },
  });
}

function createMobileStyles(colors: ColorTokens) {
  return StyleSheet.create({
    mobileHeading: {
      color: colors.foreground,
      fontFamily: typeTokens.sans,
      fontSize: typeTokens.h5,
      fontWeight: "700",
      lineHeight: 28,
    },
    mobileIntro: {
      color: colors.mutedForeground,
      fontFamily: typeTokens.sans,
      fontSize: typeTokens.bodySmall,
      lineHeight: 20,
      marginBottom: space.space2,
    },
    mobilePicker: {
      gap: space.space3,
      padding: space.space4,
      paddingBottom: space.space12,
    },
    mobileProjectCard: {
      backgroundColor: colors.surfaceRaised,
      borderColor: colors.border,
      borderRadius: radius.lg,
      borderWidth: 1,
      padding: space.space2,
    },
  });
}

function createNavigationRowStyles(colors: ColorTokens) {
  return StyleSheet.create({
    navigationContent: {
      padding: space.space2,
      paddingBottom: space.space6,
    },
    navigationLabel: {
      color: colors.foreground,
      flex: 1,
      fontFamily: typeTokens.sans,
      fontSize: typeTokens.bodySmall,
      fontWeight: "600",
      lineHeight: 20,
    },
    navigationMeta: {
      color: colors.mutedForeground,
      fontFamily: typeTokens.sans,
      fontSize: typeTokens.caption,
      maxWidth: 128,
    },
    navigationRow: {
      alignItems: "center",
      borderColor: "transparent",
      borderRadius: radius.md,
      borderWidth: 1,
      flexDirection: "row",
      gap: space.space2,
      minHeight: 38,
      paddingHorizontal: space.space2,
    },
  });
}

function createNodeStyles(colors: ColorTokens) {
  return StyleSheet.create({
    nodeCopy: { flex: 1 },
    nodeDetail: {
      color: colors.mutedForeground,
      fontFamily: typeTokens.sans,
      fontSize: 11,
      lineHeight: 14,
    },
    nodeStatus: {
      alignItems: "center",
      flex: 1,
      flexDirection: "row",
      gap: space.space2,
    },
    nodeTitle: {
      color: colors.foreground,
      fontFamily: typeTokens.sans,
      fontSize: typeTokens.caption,
      fontWeight: "600",
      lineHeight: 16,
    },
  });
}

function createNavigationStateStyles(colors: ColorTokens) {
  return StyleSheet.create({
    pressed: { opacity: 0.7 },
    projectGroup: { marginBottom: space.space1 },
    readyDot: {
      backgroundColor: colors.statusPositiveForeground,
      borderRadius: radius.full,
      height: 7,
      width: 7,
    },
    sectionLabel: {
      color: colors.mutedForeground,
      fontFamily: typeTokens.sans,
      fontSize: 11,
      fontWeight: "700",
      letterSpacing: 0.7,
      lineHeight: 20,
      paddingHorizontal: space.space2,
      textTransform: "uppercase",
    },
    selectedRow: { backgroundColor: colors.accent },
  });
}

function createSessionStyles(colors: ColorTokens) {
  return StyleSheet.create({
    sessionCopy: { flex: 1, gap: 2 },
    sessionList: {
      borderLeftColor: colors.border,
      borderLeftWidth: 1,
      marginLeft: 17,
      paddingLeft: space.space1,
    },
    sessionMeta: {
      color: colors.mutedForeground,
      flex: 1,
      fontFamily: typeTokens.sans,
      fontSize: 11,
      lineHeight: 14,
    },
    sessionRow: {
      alignItems: "center",
      borderColor: "transparent",
      borderRadius: radius.md,
      borderWidth: 1,
      flexDirection: "row",
      gap: space.space2,
      minHeight: 50,
      paddingHorizontal: space.space2,
      paddingVertical: space.space1,
    },
    sessionTitle: {
      color: colors.foreground,
      flex: 1,
      fontFamily: typeTokens.sans,
      fontSize: typeTokens.caption,
      fontWeight: "500",
      lineHeight: 16,
    },
    sessionTitleRow: {
      alignItems: "center",
      flexDirection: "row",
      gap: space.space2,
    },
  });
}

function createSidebarStyles(colors: ColorTokens) {
  return StyleSheet.create({
    sidebar: {
      backgroundColor: colors.sidebar,
      borderRightColor: colors.border,
      borderRightWidth: 1,
      flexGrow: 0,
      flexShrink: 0,
    },
    sidebarFooter: {
      alignItems: "center",
      borderTopColor: colors.border,
      borderTopWidth: 1,
      flexDirection: "row",
      gap: space.space2,
      minHeight: 58,
      paddingHorizontal: space.space3,
    },
    unreadDot: {
      backgroundColor: colors.statusWarningForeground,
      borderRadius: radius.full,
      height: 6,
      width: 6,
    },
  });
}
