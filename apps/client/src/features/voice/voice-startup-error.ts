import { SingleSessionClientError } from "@maiaos/client-core/single-session";
import { Effect } from "effect";

import { VoiceInputCaptureError } from "./voice-input-capture.ts";

export type VoiceStartupStage = "gateway-token" | "microphone" | "node-context";

// Protocol reason keys are intentionally preserved.
const clientMessage = (reason: SingleSessionClientError["reason"]): string => {
  switch (reason) {
    case "bounds_exceeded":
      return "Voice setup exceeded supported limits. Restart voice.";
    case "credential_unavailable":
      return "AI Gateway is not configured in the Desktop process. Restart Desktop with Gateway configured.";
    case "denied":
      return "Voice setup was denied. Check Maia Node authorization.";
    case "offline":
      return "Maia Node is unavailable. Start or reconnect Maia Node, then retry.";
    case "protocol_rejected":
      return "Voice setup returned an incompatible response. Check Desktop and Maia Node versions.";
    case "saturated":
      return "Realtime voice is busy. Try again in a moment.";
    case "stale":
      return "Workspace context changed or is missing. Reload the Workspace, then retry.";
    case "timed_out":
      return "Voice setup timed out. Check Maia Node and Gateway connectivity, then retry.";
  }
};

// Project typed failures before crossing any Promise/Fiber boundary. Never expose
// provider messages, endpoints, headers, credentials, or arbitrary error fields.
export const publicVoiceStartupError = (
  stage: VoiceStartupStage,
  error: unknown,
): string => {
  if (error instanceof VoiceInputCaptureError)
    return error.reason === "denied"
      ? "Microphone permission was denied. Allow microphone access for Maia Desktop in System Settings, then retry. [voice:microphone:denied]"
      : "Microphone capture is unavailable. Check that a microphone is connected and Desktop can access it. [voice:microphone:unavailable]";
  if (error instanceof SingleSessionClientError)
    return `${clientMessage(error.reason)} [voice:${stage}:${error.reason}]`;
  return `Voice startup failed. Restart Desktop and retry. [voice:${stage}:unexpected]`;
};

export const withVoiceStartupDiagnostic = <TSuccess, TError, TRequirements>(
  stage: VoiceStartupStage,
  program: Effect.Effect<TSuccess, TError, TRequirements>,
): Effect.Effect<TSuccess, string, TRequirements> =>
  program.pipe(
    Effect.mapError((error) => publicVoiceStartupError(stage, error)),
  );
