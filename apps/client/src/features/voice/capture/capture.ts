import { Context, Data, type Effect } from "effect";

type VoiceInputCaptureErrorReason = "denied" | "unavailable";

export class VoiceInputCaptureError extends Data.TaggedError(
  "VoiceInputCaptureError",
)<{
  readonly message: string;
  readonly reason: VoiceInputCaptureErrorReason;
}> {
  constructor(reason: VoiceInputCaptureErrorReason) {
    super({ message: "Microphone capture is unavailable.", reason });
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

type VoiceInputService = {
  readonly acquire: AcquireVoiceInput;
};

export class VoiceInput extends Context.Service<
  VoiceInput,
  VoiceInputService
>()("@maiaos/client/voice/VoiceInput") {}
