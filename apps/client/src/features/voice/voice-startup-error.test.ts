import assert from "node:assert/strict";
import { test } from "node:test";

import { SingleSessionClientError } from "@maiaos/client-core/single-session";
import { Effect, Layer } from "effect";

import { VoiceInput, VoiceInputCaptureError } from "./voice-input-capture.ts";
import {
  publicVoiceStartupError,
  withVoiceStartupDiagnostic,
} from "./voice-startup-error.ts";

(
  [
    "credential_unavailable",
    "protocol_rejected",
    "offline",
  ] as const satisfies readonly string[]
).forEach((reason) => {
  void test(`startup projects typed ${reason} before the Fiber boundary`, () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const stage =
          reason === "credential_unavailable"
            ? "gateway-token"
            : "node-context";
        const error = new SingleSessionClientError({
          capability:
            stage === "gateway-token"
              ? "voice.realtime.token"
              : "voice.orchestrator",
          message:
            "PRIVATE_TOKEN https://private.invalid/ Authorization: secret",
          reason,
        });
        const message = yield* Effect.flip(
          withVoiceStartupDiagnostic(stage, Effect.fail(error)),
        );
        assert.match(
          message,
          new RegExp(`\\[voice:${stage}:${reason}\\]`, "u"),
        );
        assert.doesNotMatch(
          message,
          /PRIVATE_TOKEN|private.invalid|Authorization|secret|FiberFailure/u,
        );
        assert.notEqual(message, "Realtime voice is unavailable.");
      }),
    ));
});

void test("microphone denial is projected inside the provided capture service", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const program = Effect.gen(function* () {
        const input = yield* VoiceInput;
        return yield* withVoiceStartupDiagnostic("microphone", input.acquire());
      });
      const message = yield* Effect.flip(
        program.pipe(
          Effect.provide(
            Layer.succeed(VoiceInput, {
              acquire: () => Effect.fail(new VoiceInputCaptureError("denied")),
            }),
          ),
        ),
      );
      assert.match(
        message,
        /Allow microphone access.*\[voice:microphone:denied\]/u,
      );
    }),
  ));

void test("unknown failures never project arbitrary messages", () => {
  assert.equal(
    publicVoiceStartupError("gateway-token", new Error("private")),
    "Voice startup failed. Restart Desktop and retry. [voice:gateway-token:unexpected]",
  );
});
