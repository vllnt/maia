import { type ComponentType, lazy, Suspense, useMemo } from "react";

import { useMaiaThemeColors } from "../../ui/design-system-provider";

import type { GatewayRealtimeSessionProps } from "./gateway-realtime-session.types";
import { useVoiceSessionController } from "./use-voice-session-controller";
import { createVoiceSessionStyles } from "./voice-session-styles";
import { VoiceSessionView } from "./voice-session-view";

const GatewayRealtimeSession = lazy(
  async (): Promise<{
    default: ComponentType<GatewayRealtimeSessionProps>;
  }> => import("./gateway-realtime-session"),
);

function RealtimeBoundary({
  controller,
}: {
  readonly controller: ReturnType<typeof useVoiceSessionController>;
}) {
  if (controller.setup === undefined || controller.stream === undefined)
    return null;
  const handleError = controller.reportRealtimeError;
  const handleInputTranscript = controller.stageVoiceTranscript;
  const handleStatus = controller.handleRealtimeStatus;
  const handleTranscript = controller.setRealtimeTranscript;
  return (
    <Suspense fallback={null}>
      <GatewayRealtimeSession
        feedbackMuted={controller.feedbackMuted}
        key={`voice-${String(controller.sessionGeneration)}`}
        listening={controller.listening}
        onError={handleError}
        onInputTranscript={handleInputTranscript}
        onStatus={handleStatus}
        onTranscript={handleTranscript}
        setup={controller.setup}
        stream={controller.stream}
      />
    </Suspense>
  );
}

export function VoiceSessionCockpit() {
  const colors = useMaiaThemeColors();
  const controller = useVoiceSessionController();
  const styles = useMemo(() => createVoiceSessionStyles(colors), [colors]);
  return (
    <>
      <VoiceSessionView
        colors={colors}
        controller={controller}
        styles={styles}
      />
      <RealtimeBoundary controller={controller} />
    </>
  );
}
