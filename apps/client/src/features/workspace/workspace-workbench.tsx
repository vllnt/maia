import { useMemo } from "react";

import { Text, View } from "@tamagui/core";
import {
  Activity,
  AlertCircle,
  Bot,
  CheckCircle2,
  CircleStop,
  Clock3,
  FileCode2,
  FileDiff,
  GitBranch,
  Inbox,
  Play,
  RotateCcw,
  Send,
  ShieldCheck,
  Terminal,
  XCircle,
} from "lucide-react-native";
import { ActivityIndicator, StyleSheet } from "react-native";

import { Badge } from "../../ui/atoms/badge";
import { Button } from "../../ui/atoms/button";
import { Heading } from "../../ui/atoms/heading";
import { InteractiveFrame } from "../../ui/atoms/interactive-frame";
import { ScrollSurface as ScrollView } from "../../ui/atoms/scroll-surface";
import { semanticLabelProps } from "../../ui/atoms/semantic-accessibility";
import { TextField as TextInput } from "../../ui/atoms/text-field";
import {
  type ColorTokens,
  icon,
  radius,
  space,
  type as typeTokens,
} from "../../ui/tokens";

import {
  type ActivityItem,
  type DiffLine,
  type FixtureView,
  type ProjectFixture,
  prototypeFixture,
  type SessionFixture,
} from "./workspace-fixture";
import {
  steerDraftLimit,
  type WorkspaceAction,
  type WorkspaceState,
} from "./workspace-model";

const activityIcons = {
  assistant: Bot,
  command: Terminal,
  file: FileCode2,
  system: Activity,
} as const;

type WorkbenchProps = {
  colors: ColorTokens;
  compact?: boolean;
  dispatch: React.Dispatch<WorkspaceAction>;
  project?: ProjectFixture;
  session?: SessionFixture;
  state: WorkspaceState;
};

export function WorkspaceWorkbench(props: WorkbenchProps) {
  const { colors, compact = false, dispatch, project, session, state } = props;
  const styles = useMemo(() => createStyles(colors), [colors]);

  return (
    <View {...semanticLabelProps("Workspace")} style={styles.workbench}>
      <WorkbenchToolbar
        colors={colors}
        compact={compact}
        dispatch={dispatch}
        project={project}
        session={session}
        state={state}
      />
      <FixtureSwitcher colors={colors} dispatch={dispatch} state={state} />
      <View style={styles.workbenchBody}>
        <WorkspaceStateContent {...props} />
      </View>
    </View>
  );
}

function WorkbenchToolbar({
  colors,
  compact,
  dispatch,
  project,
  session,
  state,
}: WorkbenchProps & { compact: boolean }) {
  const styles = useMemo(() => createStyles(colors), [colors]);

  return (
    <View style={[styles.toolbar, compact && styles.compactToolbar]}>
      <View style={styles.toolbarIdentity}>
        {compact ? null : (
          <Text numberOfLines={1} style={styles.projectCrumb}>
            {project?.name ?? "No project"} /
          </Text>
        )}
        <Heading level={2} numberOfLines={1} style={styles.sessionHeading}>
          {session?.title ?? "Workspace"}
        </Heading>
        {session === undefined ? null : (
          <View style={styles.branchBadge}>
            <GitBranch color={colors.mutedForeground} size={12} />
            <Text numberOfLines={1} style={styles.branchLabel}>
              {session.branch}
            </Text>
          </View>
        )}
      </View>
      {state.runState === "streaming" ? (
        <Button
          icon={CircleStop}
          onPress={() => {
            dispatch({ type: "interrupt" });
          }}
          style={styles.toolbarButton}
          variant="secondary"
        >
          Interrupt
        </Button>
      ) : state.runState === "interrupted" ? (
        <Button
          icon={Play}
          onPress={() => {
            dispatch({ type: "resume" });
          }}
          style={styles.toolbarButton}
          variant="primary"
        >
          Resume
        </Button>
      ) : (
        <Badge tone="warning">Waiting</Badge>
      )}
    </View>
  );
}

function FixtureSwitcher({
  colors,
  dispatch,
  state,
}: Pick<WorkbenchProps, "colors" | "dispatch" | "state">) {
  const styles = useMemo(() => createStyles(colors), [colors]);
  const views: readonly { label: string; value: FixtureView }[] = [
    { label: "Live", value: "live" },
    { label: "Loading", value: "loading" },
    { label: "Empty", value: "empty" },
    { label: "Error", value: "error" },
  ];

  return (
    <View style={styles.fixtureBar}>
      <View style={styles.fixtureNotice}>
        <ShieldCheck color={colors.mutedForeground} size={14} />
        <Text style={styles.fixtureNoticeText}>Synthetic fixture only.</Text>
      </View>
      <View
        {...semanticLabelProps("Fixture states")}
        style={styles.fixtureTabs}
      >
        {views.map((view) => {
          const selected = state.fixtureView === view.value;
          return (
            <FixtureStateButton
              colors={colors}
              key={view.value}
              label={view.label}
              onPress={() => {
                dispatch({ type: "set-view", view: view.value });
              }}
              selected={selected}
            />
          );
        })}
      </View>
    </View>
  );
}

function FixtureStateButton({
  colors,
  label,
  onPress,
  selected,
}: {
  colors: ColorTokens;
  label: string;
  onPress: () => void;
  selected: boolean;
}) {
  const styles = useMemo(() => createStyles(colors), [colors]);
  return (
    <InteractiveFrame
      label={label}
      onPress={onPress}
      selected={selected}
      style={({ focused, pressed }) => [
        styles.fixtureTab,
        selected && styles.fixtureTabSelected,
        focused && styles.focused,
        pressed && styles.pressed,
      ]}
    >
      {() => (
        <Text
          style={[
            styles.fixtureTabLabel,
            selected && styles.fixtureTabLabelSelected,
          ]}
        >
          {label}
        </Text>
      )}
    </InteractiveFrame>
  );
}

function WorkspaceStateContent(props: WorkbenchProps) {
  const { colors, dispatch, state } = props;

  switch (state.fixtureView) {
    case "empty":
      return (
        <CenteredState
          colors={colors}
          detail="Create or select a session when a node-backed source is connected."
          icon={Inbox}
          title="No sessions in this project"
        />
      );
    case "error":
      return (
        <CenteredState
          action={
            <Button
              icon={RotateCcw}
              onPress={() => {
                dispatch({ type: "retry" });
              }}
              variant="primary"
            >
              Retry fixture
            </Button>
          }
          colors={colors}
          detail="The synthetic recovery state is explicit and never converted to success."
          icon={XCircle}
          title="Couldn’t restore this session"
          tone="danger"
        />
      );
    case "loading":
      return <LoadingState colors={colors} />;
    case "live":
      return <LiveWorkspace {...props} />;
  }
}

function LiveWorkspace({
  colors,
  compact = false,
  dispatch,
  project,
  session,
  state,
}: WorkbenchProps) {
  const styles = useMemo(() => createStyles(colors), [colors]);

  return (
    <View style={styles.liveWorkspace}>
      <ScrollView
        contentContainerStyle={[
          styles.transcript,
          compact && styles.compactTranscript,
        ]}
      >
        <InterruptedBanner
          colors={colors}
          dispatch={dispatch}
          visible={state.runState === "interrupted"}
        />
        <ConversationIntro colors={colors} session={session} state={state} />

        <ActivityList colors={colors} items={state.activity} />
        <WorkspaceReview
          colors={colors}
          dispatch={dispatch}
          embedded
          state={state}
        />

        <View style={styles.contextLine}>
          <Text style={styles.contextText}>
            {project?.path ?? "No project path"} · {state.lastNotice}
          </Text>
        </View>
      </ScrollView>

      <SteerComposer colors={colors} dispatch={dispatch} state={state} />
    </View>
  );
}

function InterruptedBanner({
  colors,
  dispatch,
  visible,
}: Pick<WorkbenchProps, "colors" | "dispatch"> & { visible: boolean }) {
  const styles = useMemo(() => createStyles(colors), [colors]);
  if (!visible) return null;
  return (
    <View style={styles.interruptedBanner}>
      <AlertCircle color={colors.statusWarningForeground} size={icon.default} />
      <View style={styles.bannerCopy}>
        <Text style={styles.bannerTitle}>Turn interrupted</Text>
        <Text style={styles.bannerDetail}>
          The fixture stream is paused and can be resumed safely.
        </Text>
      </View>
      <Button
        icon={Play}
        onPress={() => {
          dispatch({ type: "resume" });
        }}
        style={styles.inlineButton}
        variant="secondary"
      >
        Resume turn
      </Button>
    </View>
  );
}

function ConversationIntro({
  colors,
  session,
  state,
}: Pick<WorkbenchProps, "colors" | "session" | "state">) {
  const styles = useMemo(() => createStyles(colors), [colors]);
  return (
    <>
      <View style={styles.userPrompt}>
        <Text style={styles.messageEyebrow}>You</Text>
        <Text style={styles.userPromptText}>
          Build the first universal Maia workspace around a durable, node-owned
          development session.
        </Text>
      </View>
      <View style={styles.agentMessage}>
        <View style={styles.agentAvatar}>
          <Bot color={colors.primaryForeground} size={icon.default} />
        </View>
        <View style={styles.agentCopy}>
          <View style={styles.agentHeading}>
            <Text style={styles.agentName}>
              Maia · {session?.runtime ?? "Codex"}
            </Text>
            <Badge
              tone={state.runState === "streaming" ? "positive" : "warning"}
            >
              {state.runState === "streaming" ? "Working" : "Paused"}
            </Badge>
          </View>
          <Text style={styles.agentText}>
            I mapped the accepted ADE surfaces into a responsive workbench. This
            view is fixture-only; future live data must arrive through the
            authenticated Maia SDK and remain node-authoritative.
          </Text>
        </View>
      </View>
    </>
  );
}

function ActivityList({
  colors,
  items,
}: {
  colors: ColorTokens;
  items: readonly ActivityItem[];
}) {
  const styles = useMemo(() => createStyles(colors), [colors]);
  return (
    <View style={styles.activityList}>
      <Text style={styles.activityHeading}>Activity</Text>
      {items.map((item) => {
        const ItemIcon = activityIcons[item.kind];
        return (
          <View key={item.id} style={styles.activityRow}>
            <View style={styles.activityIcon}>
              <ItemIcon color={colors.mutedForeground} size={14} />
            </View>
            <View style={styles.activityCopy}>
              <View style={styles.activityTitleRow}>
                <Text style={styles.activityLabel}>{item.label}</Text>
                <Text style={styles.activityTime}>{item.time}</Text>
              </View>
              <Text style={styles.activityDetail}>{item.detail}</Text>
            </View>
          </View>
        );
      })}
    </View>
  );
}

function SteerComposer({
  colors,
  dispatch,
  state,
}: Pick<WorkbenchProps, "colors" | "dispatch" | "state">) {
  const styles = useMemo(() => createStyles(colors), [colors]);
  return (
    <View style={styles.composerWrap}>
      <View style={styles.composer}>
        <TextInput
          accessibilityLabel="Steer this turn"
          maxLength={steerDraftLimit}
          multiline
          onChangeText={(value) => {
            dispatch({ type: "set-steer-draft", value });
          }}
          placeholder="Ask Maia to change direction…"
          placeholderTextColor={colors.mutedForeground}
          style={styles.composerInput}
          value={state.steerDraft}
        />
        <Button
          accessibilityLabel="Send steer"
          disabled={state.steerDraft.trim().length === 0}
          icon={Send}
          onPress={() => {
            dispatch({ type: "steer" });
          }}
          style={styles.sendButton}
          variant="primary"
        >
          Send
        </Button>
      </View>
      <Text style={styles.composerHint}>
        Fixture interaction · Enter text is inert until a node-backed turn
        exists
      </Text>
    </View>
  );
}

export function WorkspaceReview({
  colors,
  dispatch,
  embedded = false,
  state,
}: Pick<WorkbenchProps, "colors" | "dispatch" | "state"> & {
  embedded?: boolean;
}) {
  const styles = useMemo(() => createStyles(colors), [colors]);
  return (
    <View style={[styles.review, !embedded && styles.reviewStandalone]}>
      {embedded ? null : (
        <View>
          <Heading level={2} style={styles.reviewHeading}>
            Review
          </Heading>
          <Text style={styles.reviewIntro}>
            Explicit fixture decisions and the proposed change stay inspectable.
          </Text>
        </View>
      )}
      <View role="tablist" style={styles.reviewTabs}>
        <ReviewTab
          colors={colors}
          label="Approval"
          onPress={() => {
            dispatch({ tab: "approval", type: "set-review-tab" });
          }}
          selected={state.reviewTab === "approval"}
        />
        <ReviewTab
          colors={colors}
          label="Diff"
          onPress={() => {
            dispatch({ tab: "diff", type: "set-review-tab" });
          }}
          selected={state.reviewTab === "diff"}
        />
      </View>
      {state.reviewTab === "approval" ? (
        <ApprovalCard colors={colors} dispatch={dispatch} state={state} />
      ) : (
        <DiffCard colors={colors} />
      )}
    </View>
  );
}

function ReviewTab({
  colors,
  label,
  onPress,
  selected,
}: {
  colors: ColorTokens;
  label: string;
  onPress: () => void;
  selected: boolean;
}) {
  const styles = useMemo(() => createStyles(colors), [colors]);
  return (
    <InteractiveFrame
      label={label}
      onPress={onPress}
      role="tab"
      selected={selected}
      style={({ pressed }) => [
        styles.reviewTab,
        selected && styles.reviewTabSelected,
        pressed && styles.pressed,
      ]}
    >
      {() => (
        <Text
          style={[
            styles.reviewTabLabel,
            selected && styles.reviewTabLabelSelected,
          ]}
        >
          {label}
        </Text>
      )}
    </InteractiveFrame>
  );
}

function ApprovalCard({
  colors,
  dispatch,
  state,
}: Pick<WorkbenchProps, "colors" | "dispatch" | "state">) {
  const styles = useMemo(() => createStyles(colors), [colors]);

  return (
    <View style={styles.approvalCard}>
      <ApprovalSummary colors={colors} state={state} />
      <ApprovalDecision colors={colors} dispatch={dispatch} state={state} />
    </View>
  );
}

function ApprovalSummary({
  colors,
  state,
}: Pick<WorkbenchProps, "colors" | "state">) {
  const styles = useMemo(() => createStyles(colors), [colors]);
  return (
    <>
      <View style={styles.approvalHeader}>
        <View style={styles.approvalIcon}>
          <ShieldCheck
            color={colors.statusWarningForeground}
            size={icon.default}
          />
        </View>
        <View style={styles.approvalTitleCopy}>
          <Text style={styles.approvalTitle}>Command needs approval</Text>
          <Text style={styles.approvalReason}>
            {prototypeFixture.approval.reason}
          </Text>
        </View>
        <Badge
          tone={
            state.approvalState === "approved"
              ? "positive"
              : state.approvalState === "denied"
                ? "danger"
                : "warning"
          }
        >
          {approvalLabel(state.approvalState)}
        </Badge>
      </View>
      <View style={styles.commandBlock}>
        <Text style={styles.commandText}>
          {prototypeFixture.approval.command}
        </Text>
      </View>
      <View style={styles.approvalMeta}>
        <Clock3 color={colors.mutedForeground} size={13} />
        <Text style={styles.approvalMetaText}>
          Fixture expires in {prototypeFixture.approval.expiresIn} ·{" "}
          {prototypeFixture.approval.capability}
        </Text>
      </View>
    </>
  );
}

function ApprovalDecision({
  colors,
  dispatch,
  state,
}: Pick<WorkbenchProps, "colors" | "dispatch" | "state">) {
  const styles = useMemo(() => createStyles(colors), [colors]);
  const pending = state.approvalState === "pending";
  return pending ? (
    <View style={styles.approvalActions}>
      <Button
        onPress={() => {
          dispatch({ type: "deny" });
        }}
        style={styles.approvalButton}
        variant="secondary"
      >
        Deny
      </Button>
      <Button
        icon={CheckCircle2}
        onPress={() => {
          dispatch({ type: "approve" });
        }}
        style={styles.approvalButton}
        variant="primary"
      >
        Approve once
      </Button>
    </View>
  ) : (
    <Text style={styles.decisionNotice}>{state.lastNotice}</Text>
  );
}

function DiffCard({ colors }: { colors: ColorTokens }) {
  const styles = useMemo(() => createStyles(colors), [colors]);
  return (
    <View style={styles.diffCard}>
      <View style={styles.diffHeader}>
        <View style={styles.diffIdentity}>
          <FileDiff color={colors.mutedForeground} size={icon.default} />
          <View>
            <Text style={styles.diffFile}>{prototypeFixture.diff.file}</Text>
            <Text style={styles.diffDetail}>Unified fixture diff.</Text>
          </View>
        </View>
        <Text style={styles.diffStats}>
          +{prototypeFixture.diff.additions} −{prototypeFixture.diff.deletions}
        </Text>
      </View>
      <ScrollView horizontal>
        <View style={styles.diffLines}>
          {prototypeFixture.diff.lines.map((line, index) => (
            <DiffRow
              colors={colors}
              key={`${line.kind}-${String(line.oldLine ?? line.newLine ?? index)}`}
              line={line}
            />
          ))}
        </View>
      </ScrollView>
    </View>
  );
}

function DiffRow({ colors, line }: { colors: ColorTokens; line: DiffLine }) {
  const styles = useMemo(() => createStyles(colors), [colors]);
  const background =
    line.kind === "added"
      ? colors.diffAdded
      : line.kind === "removed"
        ? colors.diffRemoved
        : colors.surfaceRaised;
  const foreground =
    line.kind === "added"
      ? colors.diffAddedForeground
      : line.kind === "removed"
        ? colors.diffRemovedForeground
        : colors.mutedForeground;
  const marker =
    line.kind === "added" ? "+" : line.kind === "removed" ? "−" : " ";
  return (
    <View style={[styles.diffRow, { backgroundColor: background }]}>
      <Text style={[styles.lineNumber, { color: foreground }]}>
        {line.oldLine ?? ""}
      </Text>
      <Text style={[styles.lineNumber, { color: foreground }]}>
        {line.newLine ?? ""}
      </Text>
      <Text style={[styles.diffCode, { color: foreground }]}>
        {marker} {line.content}
      </Text>
    </View>
  );
}

function LoadingState({ colors }: { colors: ColorTokens }) {
  const styles = useMemo(() => createStyles(colors), [colors]);
  return (
    <View style={styles.loadingWrap}>
      <View style={styles.loadingHeader}>
        <ActivityIndicator
          accessibilityLabel="Loading session history"
          color={colors.foreground}
        />
        <Heading level={2} style={styles.stateTitle}>
          Loading session history…
        </Heading>
      </View>
      <View style={styles.loadingSkeleton} />
      <View style={[styles.loadingSkeleton, styles.loadingSkeletonShort]} />
      <View style={styles.loadingSkeleton} />
    </View>
  );
}

function CenteredState({
  action,
  colors,
  detail,
  icon: Icon,
  title,
  tone = "neutral",
}: {
  action?: React.ReactNode;
  colors: ColorTokens;
  detail: string;
  icon: typeof Inbox;
  title: string;
  tone?: "danger" | "neutral";
}) {
  const styles = useMemo(() => createStyles(colors), [colors]);
  return (
    <View style={styles.centeredState}>
      <View
        style={[styles.stateIcon, tone === "danger" && styles.stateIconDanger]}
      >
        <Icon
          color={
            tone === "danger" ? colors.destructive : colors.mutedForeground
          }
          size={24}
        />
      </View>
      <Heading level={2} style={styles.stateTitle}>
        {title}
      </Heading>
      <Text style={styles.stateDetail}>{detail}</Text>
      {action}
    </View>
  );
}

function approvalLabel(state: WorkspaceState["approvalState"]) {
  switch (state) {
    case "approved":
      return "Approved";
    case "denied":
      return "Denied";
    case "pending":
      return "Pending";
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
    ...createActivityStyles(colors),
    ...createAgentStyles(colors),
    ...createApprovalStyles(colors),
    ...createBannerStyles(colors),
    ...createComposerStyles(colors),
    ...createContextStyles(colors),
    ...createDiffStyles(colors),
    ...createFixtureStyles(colors),
    ...createLoadingStyles(colors),
    ...createMessageStyles(colors),
    ...createReviewStyles(colors),
    ...createStateStyles(colors),
    ...createToolbarStyles(colors),
    ...createWorkspaceStateStyles(colors),
  };
}

function createActivityStyles(colors: ColorTokens) {
  return StyleSheet.create({
    activityCopy: { flex: 1, gap: 2 },
    activityDetail: {
      color: colors.mutedForeground,
      fontFamily: typeTokens.sans,
      fontSize: typeTokens.bodySmall,
      lineHeight: 20,
    },
    activityHeading: {
      color: colors.mutedForeground,
      fontFamily: typeTokens.sans,
      fontSize: 11,
      fontWeight: "700",
      letterSpacing: 0.7,
      lineHeight: 20,
      textTransform: "uppercase",
    },
    activityIcon: {
      alignItems: "center",
      backgroundColor: colors.muted,
      borderRadius: radius.full,
      height: 28,
      justifyContent: "center",
      width: 28,
    },
    activityLabel: {
      color: colors.foreground,
      flex: 1,
      fontFamily: typeTokens.sans,
      fontSize: typeTokens.bodySmall,
      fontWeight: "600",
      lineHeight: 20,
    },
    activityList: { gap: space.space3 },
    activityRow: {
      alignItems: "flex-start",
      flexDirection: "row",
      gap: space.space3,
    },
    activityTime: {
      color: colors.mutedForeground,
      fontFamily: typeTokens.sans,
      fontSize: typeTokens.caption,
      fontVariant: ["tabular-nums"],
      lineHeight: 16,
    },
    activityTitleRow: { flexDirection: "row", gap: space.space2 },
  });
}

function createAgentStyles(colors: ColorTokens) {
  return StyleSheet.create({
    agentAvatar: {
      alignItems: "center",
      backgroundColor: colors.primary,
      borderRadius: radius.md,
      height: 32,
      justifyContent: "center",
      width: 32,
    },
    agentCopy: { flex: 1, gap: space.space2 },
    agentHeading: {
      alignItems: "center",
      flexDirection: "row",
      gap: space.space2,
    },
    agentMessage: {
      alignItems: "flex-start",
      flexDirection: "row",
      gap: space.space3,
    },
    agentName: {
      color: colors.foreground,
      fontFamily: typeTokens.sans,
      fontSize: typeTokens.bodySmall,
      fontWeight: "700",
      lineHeight: 20,
    },
    agentText: {
      color: colors.foreground,
      fontFamily: typeTokens.sans,
      fontSize: typeTokens.body,
      lineHeight: 25,
    },
  });
}

function createApprovalStyles(colors: ColorTokens) {
  return StyleSheet.create({
    approvalActions: {
      flexDirection: "row",
      gap: space.space2,
      justifyContent: "flex-end",
    },
    approvalButton: { minHeight: 38 },
    approvalCard: { gap: space.space3 },
    approvalHeader: {
      alignItems: "flex-start",
      flexDirection: "row",
      gap: space.space3,
    },
    approvalIcon: {
      alignItems: "center",
      backgroundColor: colors.statusWarning,
      borderRadius: radius.md,
      height: 32,
      justifyContent: "center",
      width: 32,
    },
    approvalMeta: {
      alignItems: "center",
      flexDirection: "row",
      gap: space.space2,
    },
    approvalMetaText: {
      color: colors.mutedForeground,
      flex: 1,
      fontFamily: typeTokens.sans,
      fontSize: typeTokens.caption,
      lineHeight: 16,
    },
    approvalReason: {
      color: colors.mutedForeground,
      fontFamily: typeTokens.sans,
      fontSize: typeTokens.bodySmall,
      lineHeight: 20,
    },
    approvalTitle: {
      color: colors.foreground,
      fontFamily: typeTokens.sans,
      fontSize: typeTokens.bodySmall,
      fontWeight: "700",
      lineHeight: 20,
    },
    approvalTitleCopy: { flex: 1 },
  });
}

function createBannerStyles(colors: ColorTokens) {
  return StyleSheet.create({
    bannerCopy: { flex: 1 },
    bannerDetail: {
      color: colors.statusWarningForeground,
      fontFamily: typeTokens.sans,
      fontSize: typeTokens.caption,
      lineHeight: 16,
    },
    bannerTitle: {
      color: colors.statusWarningForeground,
      fontFamily: typeTokens.sans,
      fontSize: typeTokens.bodySmall,
      fontWeight: "700",
      lineHeight: 20,
    },
    branchBadge: {
      alignItems: "center",
      backgroundColor: colors.muted,
      borderRadius: radius.full,
      flexDirection: "row",
      gap: space.space1,
      maxWidth: 180,
      paddingHorizontal: space.space2,
      paddingVertical: space.space1,
    },
    branchLabel: {
      color: colors.mutedForeground,
      fontFamily: typeTokens.sans,
      fontSize: typeTokens.caption,
      lineHeight: 16,
    },
  });
}

function createWorkspaceStateStyles(colors: ColorTokens) {
  return StyleSheet.create({
    centeredState: {
      alignItems: "center",
      flex: 1,
      gap: space.space3,
      justifyContent: "center",
      padding: space.space6,
    },
    commandBlock: {
      backgroundColor: colors.terminalBackground,
      borderRadius: radius.md,
      padding: space.space3,
    },
    commandText: {
      color: colors.terminalForeground,
      fontFamily: typeTokens.mono,
      fontSize: typeTokens.caption,
      lineHeight: 19,
    },
    compactToolbar: { minHeight: 54, paddingHorizontal: space.space3 },
    compactTranscript: { paddingHorizontal: space.space4 },
  });
}

function createComposerStyles(colors: ColorTokens) {
  return StyleSheet.create({
    composer: {
      alignItems: "flex-end",
      backgroundColor: colors.surfaceRaised,
      borderColor: colors.border,
      borderRadius: radius.lg,
      borderWidth: 1,
      flexDirection: "row",
      gap: space.space2,
      padding: space.space2,
    },
    composerHint: {
      color: colors.mutedForeground,
      fontFamily: typeTokens.sans,
      fontSize: 11,
      lineHeight: 14,
      paddingHorizontal: space.space2,
    },
    composerInput: {
      color: colors.foreground,
      flex: 1,
      fontFamily: typeTokens.sans,
      fontSize: typeTokens.bodySmall,
      lineHeight: 20,
      maxHeight: 100,
      minHeight: 42,
      outlineColor: "transparent",
      paddingHorizontal: space.space2,
      paddingVertical: space.space2,
      textAlignVertical: "top",
    },
    composerWrap: {
      alignSelf: "center",
      gap: space.space1,
      maxWidth: 900,
      paddingBottom: space.space3,
      paddingHorizontal: space.space6,
      width: "100%",
    },
  });
}

function createContextStyles(colors: ColorTokens) {
  return StyleSheet.create({
    contextLine: {
      borderTopColor: colors.border,
      borderTopWidth: 1,
      paddingTop: space.space3,
    },
    contextText: {
      color: colors.mutedForeground,
      fontFamily: typeTokens.sans,
      fontSize: typeTokens.caption,
      lineHeight: 18,
    },
    decisionNotice: {
      color: colors.foreground,
      fontFamily: typeTokens.sans,
      fontSize: typeTokens.bodySmall,
      fontWeight: "600",
      lineHeight: 20,
    },
  });
}

function createDiffStyles(colors: ColorTokens) {
  return StyleSheet.create({
    diffCard: {
      borderColor: colors.border,
      borderRadius: radius.md,
      borderWidth: 1,
      overflow: "hidden",
    },
    diffCode: {
      fontFamily: typeTokens.mono,
      fontSize: typeTokens.caption,
      lineHeight: 20,
      minWidth: 560,
      paddingHorizontal: space.space2,
    },
    diffDetail: {
      color: colors.mutedForeground,
      fontFamily: typeTokens.sans,
      fontSize: typeTokens.caption,
      lineHeight: 16,
    },
    diffFile: {
      color: colors.foreground,
      fontFamily: typeTokens.mono,
      fontSize: typeTokens.caption,
      fontWeight: "600",
      lineHeight: 16,
    },
    diffHeader: {
      alignItems: "center",
      backgroundColor: colors.surfaceInset,
      borderBottomColor: colors.border,
      borderBottomWidth: 1,
      flexDirection: "row",
      justifyContent: "space-between",
      padding: space.space3,
    },
    diffIdentity: {
      alignItems: "center",
      flexDirection: "row",
      gap: space.space2,
    },
    diffLines: { minWidth: "100%" },
    diffRow: { flexDirection: "row", minHeight: 24 },
    diffStats: {
      color: colors.mutedForeground,
      fontFamily: typeTokens.mono,
      fontSize: typeTokens.caption,
    },
  });
}

function createFixtureStyles(colors: ColorTokens) {
  return StyleSheet.create({
    fixtureBar: {
      alignItems: "center",
      backgroundColor: colors.surfaceInset,
      borderBottomColor: colors.border,
      borderBottomWidth: 1,
      flexDirection: "row",
      justifyContent: "space-between",
      minHeight: 40,
      paddingHorizontal: space.space4,
    },
    fixtureNotice: {
      alignItems: "center",
      flexDirection: "row",
      gap: space.space2,
    },
    fixtureNoticeText: {
      color: colors.mutedForeground,
      fontFamily: typeTokens.sans,
      fontSize: typeTokens.caption,
      lineHeight: 16,
    },
    fixtureTab: {
      borderColor: "transparent",
      borderRadius: radius.sm,
      borderWidth: 1,
      paddingHorizontal: space.space2,
      paddingVertical: space.space1,
    },
    fixtureTabLabel: {
      color: colors.mutedForeground,
      fontFamily: typeTokens.sans,
      fontSize: 11,
      fontWeight: "600",
      lineHeight: 16,
    },
    fixtureTabLabelSelected: { color: colors.foreground },
    fixtureTabs: { flexDirection: "row", gap: space.space1 },
    fixtureTabSelected: { backgroundColor: colors.surfaceRaised },
    focused: { borderColor: colors.focusRing, borderWidth: 2 },
    inlineButton: { minHeight: 36 },
  });
}

function createLoadingStyles(colors: ColorTokens) {
  return StyleSheet.create({
    interruptedBanner: {
      alignItems: "center",
      backgroundColor: colors.statusWarning,
      borderColor: colors.statusWarningForeground,
      borderRadius: radius.md,
      borderWidth: 1,
      flexDirection: "row",
      gap: space.space3,
      padding: space.space3,
    },
    lineNumber: {
      fontFamily: typeTokens.mono,
      fontSize: 11,
      lineHeight: 20,
      paddingHorizontal: space.space1,
      textAlign: "right",
      width: 34,
    },
    liveWorkspace: { flex: 1, minHeight: 0 },
    loadingHeader: {
      alignItems: "center",
      flexDirection: "row",
      gap: space.space3,
    },
    loadingSkeleton: {
      backgroundColor: colors.muted,
      borderRadius: radius.md,
      height: 72,
      width: "100%",
    },
    loadingSkeletonShort: { width: "68%" },
    loadingWrap: {
      alignSelf: "center",
      gap: space.space4,
      maxWidth: 800,
      padding: space.space6,
      width: "100%",
    },
  });
}

function createMessageStyles(colors: ColorTokens) {
  return StyleSheet.create({
    messageEyebrow: {
      color: colors.mutedForeground,
      fontFamily: typeTokens.sans,
      fontSize: typeTokens.caption,
      fontWeight: "700",
      lineHeight: 16,
    },
    pressed: { opacity: 0.7 },
    projectCrumb: {
      color: colors.mutedForeground,
      fontFamily: typeTokens.sans,
      fontSize: typeTokens.bodySmall,
      lineHeight: 20,
    },
  });
}

function createReviewStyles(colors: ColorTokens) {
  return StyleSheet.create({
    review: {
      backgroundColor: colors.surfaceRaised,
      borderColor: colors.border,
      borderRadius: radius.lg,
      borderWidth: 1,
      gap: space.space3,
      padding: space.space3,
    },
    reviewHeading: {
      color: colors.foreground,
      fontFamily: typeTokens.sans,
      fontSize: typeTokens.h5,
      fontWeight: "700",
      lineHeight: 28,
    },
    reviewIntro: {
      color: colors.mutedForeground,
      fontFamily: typeTokens.sans,
      fontSize: typeTokens.bodySmall,
      lineHeight: 20,
    },
    reviewStandalone: {
      alignSelf: "center",
      borderWidth: 0,
      flex: 1,
      maxWidth: 900,
      padding: space.space4,
      width: "100%",
    },
    reviewTab: {
      borderBottomColor: "transparent",
      borderBottomWidth: 2,
      borderLeftColor: "transparent",
      borderLeftWidth: 1,
      borderRightColor: "transparent",
      borderRightWidth: 1,
      borderTopColor: "transparent",
      borderTopWidth: 1,
      minHeight: 34,
      paddingHorizontal: space.space3,
      paddingVertical: space.space2,
    },
    reviewTabLabel: {
      color: colors.mutedForeground,
      fontFamily: typeTokens.sans,
      fontSize: typeTokens.bodySmall,
      fontWeight: "600",
      lineHeight: 18,
    },
    reviewTabLabelSelected: { color: colors.foreground },
    reviewTabs: {
      borderBottomColor: colors.border,
      borderBottomWidth: 1,
      flexDirection: "row",
    },
    reviewTabSelected: { borderBottomColor: colors.foreground },
  });
}

function createStateStyles(colors: ColorTokens) {
  return StyleSheet.create({
    sendButton: { minHeight: 38 },
    sessionHeading: {
      color: colors.foreground,
      flexShrink: 1,
      fontFamily: typeTokens.sans,
      fontSize: typeTokens.bodySmall,
      fontWeight: "700",
      lineHeight: 20,
    },
    stateDetail: {
      color: colors.mutedForeground,
      fontFamily: typeTokens.sans,
      fontSize: typeTokens.bodySmall,
      lineHeight: 20,
      maxWidth: 440,
      textAlign: "center",
    },
    stateIcon: {
      alignItems: "center",
      backgroundColor: colors.muted,
      borderRadius: radius.full,
      height: 52,
      justifyContent: "center",
      width: 52,
    },
    stateIconDanger: { backgroundColor: colors.diffRemoved },
    stateTitle: {
      color: colors.foreground,
      fontFamily: typeTokens.sans,
      fontSize: typeTokens.h6,
      fontWeight: "700",
      lineHeight: 24,
      textAlign: "center",
    },
  });
}

function createToolbarStyles(colors: ColorTokens) {
  return StyleSheet.create({
    toolbar: {
      alignItems: "center",
      backgroundColor: colors.surfaceRaised,
      borderBottomColor: colors.border,
      borderBottomWidth: 1,
      flexDirection: "row",
      gap: space.space3,
      justifyContent: "space-between",
      minHeight: 56,
      paddingHorizontal: space.space4,
    },
    toolbarButton: { minHeight: 36 },
    toolbarIdentity: {
      alignItems: "center",
      flex: 1,
      flexDirection: "row",
      gap: space.space2,
      minWidth: 0,
    },
    transcript: {
      alignSelf: "center",
      gap: space.space6,
      maxWidth: 900,
      padding: space.space6,
      width: "100%",
    },
    userPrompt: {
      alignSelf: "flex-end",
      backgroundColor: colors.muted,
      borderRadius: radius.lg,
      gap: space.space1,
      maxWidth: "80%",
      paddingHorizontal: space.space4,
      paddingVertical: space.space3,
    },
    userPromptText: {
      color: colors.foreground,
      fontFamily: typeTokens.sans,
      fontSize: typeTokens.body,
      lineHeight: 24,
    },
    workbench: { flex: 1, minHeight: 0 },
    workbenchBody: { flex: 1, minHeight: 0 },
  });
}
