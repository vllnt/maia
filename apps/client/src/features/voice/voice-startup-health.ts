import { Effect } from "effect";

import { VoiceInputCaptureError } from "./voice-input-capture.ts";

const failureCode = (error: unknown): "denied" | "failed" | "unavailable" => {
  if (!(error instanceof VoiceInputCaptureError)) return "failed";
  return error.reason === "denied" ? "denied" : "unavailable";
};

/** Three fixed startup stages; values and failure causes never enter logs. */
export const observeVoiceStartup = <TValue, TError, TRequirements>(
  phase: "capture" | "node-context" | "token",
  program: Effect.Effect<TValue, TError, TRequirements>,
): Effect.Effect<TValue, TError, TRequirements> =>
  Effect.logInfo(
    `voice-health client-only startup=${phase} state=pending`,
  ).pipe(
    Effect.andThen(program),
    Effect.tap(() =>
      Effect.logInfo(`voice-health client-only startup=${phase} state=ready`),
    ),
    Effect.tapError((error) =>
      Effect.logInfo(
        `voice-health client-only startup=${phase} state=failed code=${failureCode(error)}`,
      ),
    ),
    Effect.onInterrupt(() =>
      Effect.logInfo(
        `voice-health client-only startup=${phase} state=cancelled`,
      ),
    ),
  );
