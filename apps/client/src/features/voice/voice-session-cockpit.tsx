import { type ComponentType, lazy, Suspense, useMemo } from "react";

import type { WorkspaceScope } from "@maiaos/client-core/workspace-scope";

import { useMaiaThemeColors } from "../../ui/design-system-provider";

import type { GatewayRealtimeSessionProps } from "./gateway-realtime-session.types";
import { useVoiceSessionController } from "./use-voice-session-controller";
import { createVoiceSessionStyles } from "./voice-session-styles";
import { VoiceSessionView } from "./voice-session-view";

const unavailableScopeKey = "workspace-context-unavailable";

const GatewayRealtimeSession = lazy(
  async (): Promise<{
    default: ComponentType<GatewayRealtimeSessionProps>;
  }> => import("./gateway-realtime-session"),
);

function RealtimeBoundary({
  controller,
  scope,
}: {
  readonly controller: ReturnType<typeof useVoiceSessionController>;
  readonly scope?: WorkspaceScope;
}) {
  if (
    scope === undefined ||
    controller.setup === undefined ||
    controller.stream === undefined
  )
    return null;
  const handleError = controller.guardRealtimeCallback(
    controller.reportRealtimeError,
  );
  const handleInputTranscript = controller.guardRealtimeCallback(
    controller.stageVoiceTranscript,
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
        feedbackMuted={controller.feedbackMuted}
        key={`${scope.key}/realtime/${String(controller.sessionGeneration)}`}
        listening={controller.listening}
        onError={handleError}
        onInputTranscript={handleInputTranscript}
        onStatus={handleStatus}
        onTranscript={handleTranscript}
        setup={controller.setup}
        stream={controller.stream}
        systemPrompt={scope.voiceSystemPrompt}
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
  const controller = useVoiceSessionController(
    scope?.key ?? unavailableScopeKey,
  );
  const styles = useMemo(() => createVoiceSessionStyles(colors), [colors]);
  return (
    <>
      <VoiceSessionView
        colors={colors}
        controller={controller}
        onSelectFocus={onSelectFocus}
        scope={scope}
        styles={styles}
      />
      <RealtimeBoundary controller={controller} scope={scope} />
    </>
  );
}
