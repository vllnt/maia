import { Effect, type Fiber, Layer } from "effect";

import { VoiceInput, VoiceInputCaptureError } from "../features/voice/capture";

import { forkEffect } from "./runtime";

const platformVoiceInputService = VoiceInput.of({
  acquire: () => Effect.fail(new VoiceInputCaptureError("unavailable")),
});
export const platformVoiceInputLayer = Layer.succeed(
  VoiceInput,
  platformVoiceInputService,
);

export const runVoiceInputEffect = <TSuccess, TError>(
  program: Effect.Effect<TSuccess, TError, VoiceInput>,
): Fiber.Fiber<TSuccess, TError> =>
  forkEffect(
    Effect.provideService(program, VoiceInput, platformVoiceInputService),
  );
