import { Effect, type Fiber, Layer } from "effect";

import {
  VoiceInput,
  VoiceInputCaptureError,
} from "../features/voice/voice-input-capture";

const platformVoiceInputService = VoiceInput.of({
  acquire: () => Effect.fail(new VoiceInputCaptureError("unavailable")),
});
export const platformVoiceInputLayer = Layer.succeed(
  VoiceInput,
  platformVoiceInputService,
);
const platformVoiceInputContext = VoiceInput.context(platformVoiceInputService);

export const runVoiceInputEffect = <TSuccess, TError>(
  program: Effect.Effect<TSuccess, TError, VoiceInput>,
): Fiber.Fiber<TSuccess, TError> =>
  Effect.runForkWith(platformVoiceInputContext)(program);
