import { SingleSessionClientError } from "@maiaos/client-core/single-session";
import { Effect } from "effect";

import { VoiceInputCaptureError } from "./voice-input-capture.ts";

export type VoiceStartupStage = "gateway-token" | "microphone" | "node-context";

// Protocol reason keys are intentionally preserved.
/* eslint-disable @typescript-eslint/naming-convention */
const clientMessages = {
  bounds_exceeded: "Voice setup exceeded supported limits. Restart voice.",
  credential_unavailable:
    "AI Gateway is not configured in the Desktop process. Restart Desktop with Gateway configured.",
  denied: "Voice setup was denied. Check Maia Node authorization.",
  offline:
    "Maia Node is unavailable. Start or reconnect Maia Node, then retry.",
  protocol_rejected:
    "Voice setup returned an incompatible response. Check Desktop and Maia Node versions.",
  saturated: "Realtime voice is busy. Try again in a moment.",
  stale:
    "Workspace context changed or is missing. Reload the Workspace, then retry.",
  timed_out:
    "Voice setup timed out. Check Maia Node and Gateway connectivity, then retry.",
} as const;
/* eslint-enable @typescript-eslint/naming-convention */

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
    return `${clientMessages[error.reason]} [voice:${stage}:${error.reason}]`;
  return `Voice startup failed. Restart Desktop and retry. [voice:${stage}:unexpected]`;
};

export const withVoiceStartupDiagnostic = <TSuccess, TError, TRequirements>(
  stage: VoiceStartupStage,
  program: Effect.Effect<TSuccess, TError, TRequirements>,
): Effect.Effect<TSuccess, string, TRequirements> =>
  program.pipe(
    Effect.mapError((error) => publicVoiceStartupError(stage, error)),
  );
