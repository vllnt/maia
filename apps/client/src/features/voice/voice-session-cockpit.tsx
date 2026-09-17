import { type ComponentType, lazy, Suspense, useMemo, useState } from "react";

import type { WorkspaceScope } from "@maiaos/client-core/workspace-scope";
import { View } from "@tamagui/core";
import { useWindowDimensions } from "react-native";

import { useMaiaThemeColors } from "../../ui/design-system-provider";

import type { GatewayRealtimeSessionProps } from "./gateway-realtime-session.types";
import { useManagedSessionSelection } from "./managed-session-selector";
import { useVoiceSessionController } from "./use-voice-session-controller";
import { projectVoiceCockpitLayout } from "./voice-cockpit-layout";
import { voiceAuthorityMatchesWorkspaceScope } from "./voice-session-scope";
import { createVoiceSessionStyles } from "./voice-session-styles";
import { VoiceSessionView } from "./voice-session-view";

const GatewayRealtimeSession = lazy(
  async (): Promise<{
    default: ComponentType<GatewayRealtimeSessionProps>;
  }> => import("./gateway-realtime-session"),
);

function RealtimeBoundary({
  captureManagedVoice,
  controller,
  scope,
}: {
  readonly captureManagedVoice?: GatewayRealtimeSessionProps["captureManagedVoice"];
  readonly controller: ReturnType<typeof useVoiceSessionController>;
  readonly scope?: WorkspaceScope;
}) {
  if (
    scope === undefined ||
    controller.orchestratorContext === undefined ||
    controller.setup === undefined ||
    controller.stream === undefined ||
    !voiceAuthorityMatchesWorkspaceScope(
      controller.orchestratorContext.scope,
      scope,
    )
  )
    return null;
  const handleError = controller.guardRealtimeCallback(
    controller.reportRealtimeError,
  );
  const handleToolResult = controller.guardRealtimeCallback(
    controller.stageToolResult,
  );
  const handleStatus = controller.guardRealtimeCallback(
    controller.handleRealtimeStatus,
  );
  const handleTranscript = controller.guardRealtimeCallback(
    controller.setRealtimeTranscript,
  );
  return (
    <Suspense fallback={null}>
      <GatewayRealtimeSession
        captureManagedVoice={captureManagedVoice}
        feedbackMuted={controller.feedbackMuted}
        key={`${scope.key}/realtime/${String(controller.sessionGeneration)}`}
        listening={controller.listening}
        onError={handleError}
        onStatus={handleStatus}
        onToolResult={handleToolResult}
        onTranscript={handleTranscript}
        orchestrator={controller.platform.orchestrator}
        orchestratorContext={controller.orchestratorContext}
        setup={controller.setup}
        stream={controller.stream}
      />
    </Suspense>
  );
}

export function VoiceSessionCockpit({
  onSelectFocus,
  scope,
}: {
  readonly onSelectFocus?: (projectId: string, repositoryId: string) => void;
  readonly scope?: WorkspaceScope;
}) {
  const colors = useMaiaThemeColors();
  const controller = useVoiceSessionController(scope);
  const managed = useManagedSessionSelection(scope);
  const { height, width } = useWindowDimensions();
  const [columnWidth, setColumnWidth] = useState<number>();
  const layout = projectVoiceCockpitLayout({
    height,
    width: columnWidth ?? width,
  });
  const styles = useMemo(
    () => createVoiceSessionStyles(colors, layout),
    [colors, layout],
  );
  return (
    <View
      onLayout={(event) => {
        setColumnWidth(event.nativeEvent.layout.width);
      }}
      style={{ flex: 1, minHeight: 0 }}
    >
      <VoiceSessionView
        colors={colors}
        controller={controller}
        managed={managed}
        onSelectFocus={onSelectFocus}
        scope={scope}
        styles={styles}
      />
      <RealtimeBoundary
        captureManagedVoice={managed.captureVoice}
        controller={controller}
        scope={scope}
      />
    </View>
  );
}
