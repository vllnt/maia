import { Effect, type Fiber, Layer } from "effect";

import {
  type AcquireVoiceInput,
  VoiceInput,
  type VoiceInputCapture,
  VoiceInputCaptureError,
} from "../features/voice/voice-input-capture";

const releaseMediaStream = (stream: MediaStream): Effect.Effect<void> => {
  let released = false;
  return Effect.sync(() => {
    if (released) return;
    released = true;
    stream.getTracks().forEach((track) => {
      track.stop();
    });
  });
};

const captureError = (error: unknown): VoiceInputCaptureError =>
  new VoiceInputCaptureError(
    error instanceof DOMException && error.name === "NotAllowedError"
      ? "denied"
      : "unavailable",
  );

const requestOsMicrophonePermission = async (): Promise<void> => {
  if (!("__TAURI_INTERNALS__" in globalThis)) return;
  const { invoke } = await import("@tauri-apps/api/core");
  const result = await invoke<{ readonly state?: string }>(
    "microphone_permission",
  );
  if (result.state === "denied") {
    throw new DOMException("Microphone permission denied.", "NotAllowedError");
  }
  if (result.state !== "authorized") {
    throw new VoiceInputCaptureError("unavailable");
  }
};

const acquireVoiceInput: AcquireVoiceInput = () => {
  const mediaDevices = globalThis.navigator?.mediaDevices;
  if (mediaDevices === undefined)
    return Effect.fail(new VoiceInputCaptureError("unavailable"));
  return Effect.tryPromise({
    catch: captureError,
    try: async (signal): Promise<VoiceInputCapture> => {
      await requestOsMicrophonePermission();
      const stream = await mediaDevices.getUserMedia({
        audio: {
          autoGainControl: true,
          echoCancellation: true,
          noiseSuppression: true,
        },
        video: false,
      });
      if (signal.aborted) {
        stream.getTracks().forEach((track) => {
          track.stop();
        });
        throw new VoiceInputCaptureError("unavailable");
      }
      return { release: releaseMediaStream(stream), stream };
    },
  });
};

const platformVoiceInputService = VoiceInput.of({ acquire: acquireVoiceInput });
export const platformVoiceInputLayer = Layer.succeed(
  VoiceInput,
  platformVoiceInputService,
);
const platformVoiceInputContext = VoiceInput.context(platformVoiceInputService);

export const runVoiceInputEffect = <TSuccess, TError>(
  program: Effect.Effect<TSuccess, TError, VoiceInput>,
): Fiber.Fiber<TSuccess, TError> =>
  Effect.runForkWith(platformVoiceInputContext)(program);
