import { type RefObject, useRef, useState } from "react";

import { MAX_VOICE_PROPOSAL_BYTES } from "@maiaos/client-core/single-session";
import type { WorkspaceScope } from "@maiaos/client-core/workspace-scope";
import { Text, View } from "@tamagui/core";
import { Mic, MicOff, Send } from "lucide-react-native";
import { Modal, type TextInput as NativeTextInput } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { browserErrorClipboardLayer } from "../../platform/error-clipboard";
import { Button } from "../../ui/atoms/button";
import { Heading } from "../../ui/atoms/heading";
import { IconButton } from "../../ui/atoms/icon-button";
import { ScrollSurface as ScrollView } from "../../ui/atoms/scroll-surface";
import { semanticLabelProps } from "../../ui/atoms/semantic-accessibility";
import { TextField } from "../../ui/atoms/text-field";
import { useErrorCopy } from "../../ui/molecules/status-panel";
import type { ColorTokens } from "../../ui/tokens";
import { nodeStatusIndicatorModel } from "../node-status/node-status-model";
import { useNodeStatus } from "../node-status/use-node-status";
import { WorkspaceFocusSwitcher } from "../workspace/workspace-focus-switcher";

import {
  ManagedSessionSelector,
  type useManagedSessionSelection,
} from "./managed-session-selector";
import type { VoiceSessionController } from "./use-voice-session-controller";
import { projectVoiceDockStatus } from "./voice-cockpit-model";
import type { VoiceSessionStyles } from "./voice-session-styles";

type ViewProps = {
  readonly colors: ColorTokens;
  readonly composerInputRef?: RefObject<NativeTextInput | null>;
  readonly controller: VoiceSessionController;
  readonly managed: ReturnType<typeof useManagedSessionSelection>;
  readonly onSelectFocus?: (projectId: string, repositoryId: string) => void;
  readonly scope?: WorkspaceScope;
  readonly styles: VoiceSessionStyles;
};

type DisplayEntry = VoiceSessionController["realtimeTranscript"][number];

function VoiceHeader({ styles }: ViewProps) {
  const nodeStatus = nodeStatusIndicatorModel(useNodeStatus());
  return (
    <View style={styles.header}>
      <Text role="status" style={styles.statusText}>
        {nodeStatus.label}. {nodeStatus.detail}
      </Text>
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
  const handleSelectFocus = focusProps.onSelectFocus;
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
      {handleSelectFocus === undefined ? null : (
        <WorkspaceFocusSwitcher
          onSelectFocus={handleSelectFocus}
          scope={scope}
        />
      )}
    </View>
  );
}

function VoiceTranscript({ controller, styles }: ViewProps) {
  const entries: readonly DisplayEntry[] = controller.realtimeTranscript;
  return (
    <ScrollView
      accessibilityLabel="Conversation transcript"
      accessibilityLiveRegion="polite"
      contentContainerStyle={styles.transcriptContent}
      role="log"
      style={styles.transcript}
      tabIndex={0}
    >
      {entries.length === 0 ? (
        <View style={styles.emptyState}>
          <Heading level={2} style={styles.emptyTitle}>
            Maia
          </Heading>
          <Text style={styles.emptyBody}>
            Turn on the microphone to talk with Maia.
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
  const label = user ? "You" : "Maia";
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
        style={styles.composerAction}
        variant="primary"
      >
        Review
      </Button>
    </View>
  );
}

function VoiceDock({ colors, controller, styles }: ViewProps) {
  const handleMicrophonePress = controller.toggleMicrophone;
  const microphoneLabel = controller.starting
    ? "Starting microphone"
    : controller.listening
      ? "Mute microphone"
      : "Start microphone";
  const status = projectVoiceDockStatus({
    confirmationRequired: controller.state.pending !== undefined,
    listening: controller.listening,
    realtimeAvailable:
      controller.platform.realtimeAvailability === "desktop-local",
    realtimeStatus: controller.realtimeStatus,
    starting: controller.starting,
  });
  return (
    <View {...semanticLabelProps("Voice controls")} style={styles.voiceDock}>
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
      <View
        {...semanticLabelProps(`Voice state: ${status}`)}
        role="status"
        style={styles.realtimeState}
      >
        <Text style={styles.realtimeStateText}>{status}</Text>
      </View>
    </View>
  );
}

function BottomControls(props: ViewProps) {
  const { controller, styles } = props;
  const { copy, copyFeedback, copying } = useErrorCopy(
    controller.state.error ?? "",
    browserErrorClipboardLayer,
  );
  return (
    <View style={styles.bottomArea}>
      {controller.state.error === undefined ? null : (
        <View>
          <Text role="alert" selectable style={styles.errorText}>
            {controller.state.error}
          </Text>
          <Button disabled={copying} onPress={copy}>
            Copy error
          </Button>
          <Text accessibilityLiveRegion="polite">{copyFeedback}</Text>
        </View>
      )}
      {controller.state.notice === undefined ? null : (
        <Text role="status" style={styles.noticeText}>
          {controller.state.notice}
        </Text>
      )}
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
            tabIndex={0}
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
  const [advanced, setAdvanced] = useState(false);
  const handleAdvancedPress = () => {
    setAdvanced(!advanced);
  };
  const handleFeedbackPress = props.controller.toggleFeedback;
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
        <VoiceTranscript {...props} />
        <BottomControls {...props} composerInputRef={composerInputRef} />
        <Button onPress={handleAdvancedPress} variant="ghost">
          {advanced ? "Hide advanced" : "Advanced"}
        </Button>
        <View display={advanced ? "flex" : "none"}>
          <VoiceHeader {...props} />
        </View>
        {advanced || props.managed.turn.status !== "idle" ? (
          <ScrollView style={{ maxHeight: "45%" }}>
            {advanced ? (
              <>
                <WorkspaceContextStatus {...props} />
                <Button onPress={handleFeedbackPress}>
                  {props.controller.feedbackMuted
                    ? "Unmute spoken feedback"
                    : "Mute spoken feedback"}
                </Button>
                <TextComposer {...props} composerInputRef={composerInputRef} />
              </>
            ) : null}
            {props.scope !== undefined &&
            (advanced || props.managed.turn.status !== "idle") ? (
              <ManagedSessionSelector
                managed={props.managed}
                styles={props.styles}
                voiceActive={
                  props.controller.setup !== undefined ||
                  props.controller.starting
                }
              />
            ) : null}
          </ScrollView>
        ) : null}
      </View>
      <MessageConfirmation {...props} composerInputRef={composerInputRef} />
    </SafeAreaView>
  );
}
