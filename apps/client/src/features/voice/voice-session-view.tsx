import { type RefObject, useRef } from "react";

import { MAX_VOICE_PROPOSAL_BYTES } from "@maiaos/client-core/single-session";
import type { WorkspaceScope } from "@maiaos/client-core/workspace-scope";
import { Text, View } from "@tamagui/core";
import {
  Mic,
  MicOff,
  Send,
  Sparkles,
  Volume2,
  VolumeX,
} from "lucide-react-native";
import { Modal, type TextInput as NativeTextInput } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { Button } from "../../ui/atoms/button";
import { Heading } from "../../ui/atoms/heading";
import { IconButton } from "../../ui/atoms/icon-button";
import { ScrollSurface as ScrollView } from "../../ui/atoms/scroll-surface";
import { semanticLabelProps } from "../../ui/atoms/semantic-accessibility";
import { TextField } from "../../ui/atoms/text-field";
import type { ColorTokens } from "../../ui/tokens";
import { icon } from "../../ui/tokens";
import { nodeStatusIndicatorModel } from "../node-status/node-status-model";
import { useNodeStatus } from "../node-status/use-node-status";

import type { VoiceSessionController } from "./use-voice-session-controller";
import type { VoiceSessionStyles } from "./voice-session-styles";

type ViewProps = {
  readonly colors: ColorTokens;
  readonly composerInputRef?: RefObject<NativeTextInput | null>;
  readonly controller: VoiceSessionController;
  readonly onSelectFocus?: (projectId: string, repositoryId: string) => void;
  readonly scope?: WorkspaceScope;
  readonly styles: VoiceSessionStyles;
};

type DisplayEntry = VoiceSessionController["realtimeTranscript"][number];

function VoiceHeader({ colors, controller, styles }: ViewProps) {
  const sessionLabel =
    controller.sessionAvailability === "desktop-local"
      ? "Pi relay bridge ready"
      : "Pi relay unavailable";
  const nodeStatus = nodeStatusIndicatorModel(useNodeStatus());
  return (
    <View style={styles.header}>
      <View style={styles.brandMark}>
        <Sparkles color={colors.primaryForeground} size={icon.default} />
      </View>
      <View style={styles.headerCopy}>
        <Heading level={1} style={styles.title}>
          Maia
        </Heading>
        <Text style={styles.subtitle}>Single Pi voice session</Text>
      </View>
      <View style={styles.statusGroup}>
        <View
          {...semanticLabelProps(sessionLabel)}
          role="status"
          style={styles.statusPill}
        >
          <View
            style={[
              styles.statusDot,
              controller.sessionAvailability === "desktop-local"
                ? styles.statusDotReady
                : styles.statusDotUnavailable,
            ]}
          />
          <Text style={styles.statusText}>{sessionLabel}</Text>
        </View>
        <View
          {...semanticLabelProps(`${nodeStatus.label}. ${nodeStatus.detail}`)}
          role="status"
          style={styles.statusPill}
        >
          <View
            style={[
              styles.statusDot,
              nodeStatus.positive
                ? styles.statusDotReady
                : styles.statusDotUnavailable,
            ]}
          />
          <Text style={styles.statusText}>{nodeStatus.label}</Text>
        </View>
      </View>
    </View>
  );
}

type FocusMember = NonNullable<
  ViewProps["scope"]
>["context"]["systemPromptInput"]["members"][number];

function WorkspaceFocusButton({
  focus,
  member,
  onSelectFocus,
}: {
  readonly focus: { readonly projectId: string; readonly repositoryId: string };
  readonly member: FocusMember;
  readonly onSelectFocus: NonNullable<ViewProps["onSelectFocus"]>;
}) {
  const selected =
    member.projectId === focus.projectId &&
    member.repositoryId === focus.repositoryId;
  const handlePress = () => {
    onSelectFocus(member.projectId, member.repositoryId);
  };
  return (
    <Button
      accessibilityLabel={`Focus ${member.projectId} ${member.repositoryId}`}
      disabled={selected}
      onPress={handlePress}
      variant={selected ? "primary" : "secondary"}
    >
      {selected ? "Focused" : "Focus"}: {member.projectId} /{" "}
      {member.repositoryId}
    </Button>
  );
}

function WorkspaceFocusActions({ onSelectFocus, scope, styles }: ViewProps) {
  if (scope === undefined || onSelectFocus === undefined) return null;
  const focus = scope.context.systemPromptInput.focus;
  return (
    <View
      {...semanticLabelProps("Workspace focus")}
      style={styles.workspaceFocusActions}
    >
      {scope.context.systemPromptInput.members.map((member) => (
        <WorkspaceFocusButton
          focus={focus}
          key={`${member.projectId}/${member.repositoryId}`}
          member={member}
          onSelectFocus={onSelectFocus}
        />
      ))}
    </View>
  );
}

function WorkspaceContextStatus({ scope, styles, ...focusProps }: ViewProps) {
  if (scope === undefined)
    return (
      <View role="status" style={styles.workspaceContextUnavailable}>
        <Text style={styles.workspaceContextTitle}>
          Workspace context unavailable
        </Text>
        <Text style={styles.workspaceContextDetail}>
          Voice proposals remain usable, but realtime voice cannot start without
          authoritative Workspace context.
        </Text>
      </View>
    );
  const focus = scope.context.systemPromptInput.focus;
  return (
    <View
      {...semanticLabelProps("Authoritative Workspace context")}
      role="status"
      style={styles.workspaceContext}
    >
      <Text style={styles.workspaceContextTitle}>
        Workspace: {scope.workspace.name}
      </Text>
      <Text style={styles.workspaceContextDetail}>
        Focus project: {focus.projectId}
      </Text>
      <Text style={styles.workspaceContextDetail}>
        Focus repository: {focus.repositoryId}
      </Text>
      <Text style={styles.workspaceContextDetail}>
        Context revision: {scope.context.contextRevision}
      </Text>
      <WorkspaceFocusActions {...focusProps} scope={scope} styles={styles} />
    </View>
  );
}

function VoiceTranscript({ controller, styles }: ViewProps) {
  const entries: readonly DisplayEntry[] = controller.realtimeTranscript;
  return (
    <ScrollView
      contentContainerStyle={styles.transcriptContent}
      style={styles.transcript}
    >
      {entries.length === 0 ? (
        <View style={styles.emptyState}>
          <Heading level={2} style={styles.emptyTitle}>
            Ready when you are
          </Heading>
          <Text style={styles.emptyBody}>
            Start the microphone or type a message. Every Pi message waits for
            explicit confirmation.
          </Text>
        </View>
      ) : (
        entries.map((entry) => (
          <View
            key={entry.id}
            style={[
              styles.message,
              entry.role === "user"
                ? styles.userMessage
                : styles.assistantMessage,
            ]}
          >
            <TranscriptText entry={entry} styles={styles} />
          </View>
        ))
      )}
    </ScrollView>
  );
}

function TranscriptText({
  entry,
  styles,
}: {
  readonly entry: DisplayEntry;
  readonly styles: VoiceSessionStyles;
}) {
  const user = entry.role === "user";
  const label = user ? "You" : "Voice";
  return (
    <>
      <Text style={[styles.messageRole, user && styles.userMessageText]}>
        {label}
      </Text>
      <Text style={[styles.messageText, user && styles.userMessageText]}>
        {entry.text}
      </Text>
    </>
  );
}

function TextComposer({
  colors,
  composerInputRef,
  controller,
  styles,
}: ViewProps) {
  const handleDraftChange = controller.setDraft;
  const handleReviewPress = controller.reviewDraft;
  return (
    <View style={styles.composer}>
      <TextField
        accessibilityLabel="Message Pi"
        maxLength={MAX_VOICE_PROPOSAL_BYTES}
        multiline
        onChangeText={handleDraftChange}
        placeholder="Type a message for Pi…"
        placeholderTextColor={colors.mutedForeground}
        ref={composerInputRef}
        style={styles.composerInput}
        value={controller.state.draft}
      />
      <Button
        accessibilityLabel="Review message"
        disabled={controller.state.draft.trim().length === 0}
        icon={Send}
        onPress={handleReviewPress}
        variant="primary"
      >
        Review
      </Button>
    </View>
  );
}

function VoiceDock({ colors, controller, styles }: ViewProps) {
  const handleFeedbackPress = controller.toggleFeedback;
  const handleMicrophonePress = controller.toggleMicrophone;
  const microphoneLabel = controller.starting
    ? "Starting microphone"
    : controller.listening
      ? "Mute microphone"
      : "Start microphone";
  const feedbackLabel = controller.feedbackMuted
    ? "Unmute spoken feedback"
    : "Mute spoken feedback";
  return (
    <View {...semanticLabelProps("Voice controls")} style={styles.voiceDock}>
      <IconButton
        label={feedbackLabel}
        onPress={handleFeedbackPress}
        style={styles.dockButton}
      >
        {controller.feedbackMuted ? (
          <VolumeX color={colors.foreground} size={icon.large} />
        ) : (
          <Volume2 color={colors.foreground} size={icon.large} />
        )}
      </IconButton>
      <IconButton
        disabled={controller.starting}
        label={microphoneLabel}
        onPress={handleMicrophonePress}
        style={[
          styles.microphoneButton,
          controller.listening && styles.microphoneButtonActive,
        ]}
      >
        {controller.listening ? (
          <Mic color={colors.primaryForeground} size={24} />
        ) : (
          <MicOff color={colors.primaryForeground} size={24} />
        )}
      </IconButton>
      <View role="status" style={styles.realtimeState}>
        <Text style={styles.realtimeStateText}>
          {controller.starting ? "starting" : controller.realtimeStatus}
        </Text>
      </View>
    </View>
  );
}

function BottomControls(props: ViewProps) {
  const { controller, styles } = props;
  return (
    <View style={styles.bottomArea}>
      {controller.state.error === undefined ? null : (
        <Text role="alert" style={styles.errorText}>
          {controller.state.error}
        </Text>
      )}
      {controller.state.notice === undefined ? null : (
        <Text role="status" style={styles.noticeText}>
          {controller.state.notice}
        </Text>
      )}
      <TextComposer {...props} />
      <VoiceDock {...props} />
    </View>
  );
}

function MessageConfirmation({
  composerInputRef,
  controller,
  scope,
  styles,
}: ViewProps) {
  const handleCancelPress = () => {
    controller.cancelPending();
    globalThis.setTimeout(() => composerInputRef?.current?.focus(), 0);
  };
  const handleConfirmPress = controller.confirmPending;
  const pending = controller.state.pending;
  if (pending === undefined) return null;
  return (
    <Modal
      accessibilityLabel="Confirm Pi message"
      animationType="fade"
      onRequestClose={handleCancelPress}
      transparent
      visible
    >
      <View style={styles.confirmationScrim}>
        <View accessibilityViewIsModal style={styles.confirmation}>
          <Heading level={2} style={styles.confirmationTitle}>
            Send to Pi?
          </Heading>
          <ScrollView
            accessibilityLabel="Exact Pi message"
            style={styles.confirmationBodyScroll}
          >
            <Text style={styles.confirmationBody}>{pending.body}</Text>
          </ScrollView>
          <Text style={styles.confirmationHint}>
            The authenticated Pi relay is not release-qualified. This proposal
            remains review-only and cannot be sent.
          </Text>
          <View style={styles.confirmationActions}>
            <Button
              disabled={controller.state.relaying}
              onPress={handleCancelPress}
            >
              Cancel
            </Button>
            <Button
              disabled={
                controller.state.relaying ||
                controller.state.previewing ||
                pending.confirmation === undefined ||
                scope === undefined ||
                controller.sessionAvailability !== "desktop-local"
              }
              onPress={handleConfirmPress}
              variant="primary"
            >
              {controller.state.relaying
                ? "Sending…"
                : controller.state.previewing
                  ? "Preparing…"
                  : "Confirm send"}
            </Button>
          </View>
        </View>
      </View>
    </Modal>
  );
}

export function VoiceSessionView(props: ViewProps) {
  const composerInputRef = useRef<NativeTextInput>(null);
  const confirmationOpen = props.controller.state.pending !== undefined;
  return (
    <SafeAreaView style={props.styles.safeArea}>
      <View
        accessibilityElementsHidden={confirmationOpen}
        aria-hidden={confirmationOpen}
        importantForAccessibility={
          confirmationOpen ? "no-hide-descendants" : "auto"
        }
        style={props.styles.shell}
      >
        <VoiceHeader {...props} />
        <WorkspaceContextStatus {...props} />
        <VoiceTranscript {...props} />
        <BottomControls {...props} composerInputRef={composerInputRef} />
      </View>
      <MessageConfirmation {...props} composerInputRef={composerInputRef} />
    </SafeAreaView>
  );
}
