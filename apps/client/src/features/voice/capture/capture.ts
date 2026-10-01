import { Context, type Effect } from "effect";

export type VoiceInputCaptureErrorReason = "denied" | "unavailable";

export class VoiceInputCaptureError extends Error {
  readonly _tag = "VoiceInputCaptureError";
  readonly reason: VoiceInputCaptureErrorReason;

  constructor(reason: VoiceInputCaptureErrorReason) {
    super("Microphone capture is unavailable.");
    this.name = "VoiceInputCaptureError";
    this.reason = reason;
  }
}

export type VoiceInputCapture = {
  readonly release: Effect.Effect<void>;
  readonly stream: unknown;
};

export type AcquireVoiceInput = () => Effect.Effect<
  VoiceInputCapture,
  VoiceInputCaptureError
>;

export type VoiceInputService = {
  readonly acquire: AcquireVoiceInput;
};

export class VoiceInput extends Context.Service<
  VoiceInput,
  VoiceInputService
>()("@maiaos/client/voice/VoiceInput") {}
