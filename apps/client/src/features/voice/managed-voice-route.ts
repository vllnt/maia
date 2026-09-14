/* eslint-disable max-lines-per-function -- One bounded activation cache owns admission, target fencing and proof-free projection. */
/* eslint-disable unicorn/no-null -- Protocol results require explicit null error and receipt fields. */
import {
  type VoiceOrchestratorContext,
  voiceOrchestratorToolCallSchema,
  voiceOrchestratorToolResultSchema,
} from "@maiaos/client-core/single-session";
import { Effect, Semaphore } from "effect";

import type {
  makeManagedTurnController,
  ManagedTurnSummary,
} from "./managed-turn-controller.ts";

/** One captured activation; no fallback, confirmation, latest-target lookup or proof. */
export function makeManagedVoiceRoute(
  controller: ReturnType<typeof makeManagedTurnController>,
  context: VoiceOrchestratorContext,
) {
  const captured = controller.captureVoice(context);
  const admission = Semaphore.makeUnsafe(1);
  const calls = new Map<
    string,
    { summary: ManagedTurnSummary; utterance: string }
  >();
  const call = (raw: unknown) =>
    admission.withPermit(
      Effect.gen(function* () {
        const call = yield* Effect.try(() =>
          voiceOrchestratorToolCallSchema.parse(raw),
        );
        if (!captured.isCurrent())
          return yield* Effect.fail("Managed voice route stale");
        if (call.args.action === "status") {
          const status = yield* captured.readStatus();
          let data: unknown = status;
          if (status.status === "ok") {
            // Truncate on code-point boundaries; the wire schema enforces UTF-8 bounds.
            const source = status.result.text;
            const encoder = new TextEncoder();
            // Preserve UTF-8 code points; the wire does not require whole graphemes.
            // eslint-disable-next-line @typescript-eslint/no-misused-spread
            const { text } = [...(source ?? "")].reduce(
              (bounded, character) => {
                const bytes =
                  bounded.bytes +
                  encoder.encode(JSON.stringify(character)).byteLength -
                  2;
                return {
                  bytes,
                  text: bytes <= 2048 ? bounded.text + character : bounded.text,
                };
              },
              { bytes: 0, text: "" },
            );
            data = {
              ...status,
              result: {
                ...status.result,
                ...(source === undefined ? {} : { text }),
                truncated: source !== undefined && text !== source,
              },
            };
          }
          return voiceOrchestratorToolResultSchema.parse({
            action: "status",
            authority: "managed-maia-agent",
            data,
            error: null,
            interaction: null,
            receipt: null,
            releaseQualified: false,
            schemaVersion: "maia.voice-managed-status-result/v1",
            status: "managed-status",
          });
        }
        const previous = calls.get(call.toolCallId);
        if (
          previous !== undefined &&
          (previous.utterance !== call.args.utterance ||
            !captured.isPending(previous.summary))
        )
          return yield* Effect.fail("Managed voice call conflict");
        if (previous === undefined && calls.size >= 16)
          return yield* Effect.fail("Managed voice capacity exceeded");
        const summary =
          previous?.summary ??
          (yield* captured.voicePrepare(call.toolCallId, call.args.utterance));
        calls.set(call.toolCallId, { summary, utterance: call.args.utterance });
        return voiceOrchestratorToolResultSchema.parse({
          action: "ask",
          authority: "managed-maia-agent",
          error: null,
          interaction: {
            applyMethod: "voice.managed-turn.confirm",
            commandId: summary.commandId,
            expectedSessionRevision: summary.revision,
            expiresAt: summary.expiresAt,
            requiresTrustedGesture: true,
            sessionId: summary.sessionId,
          },
          receipt: null,
          releaseQualified: false,
          schemaVersion: "maia.voice-managed-preview-result/v1",
          status: "awaiting-confirmation",
        });
      }),
    );
  return Object.assign(call, { revoke: captured.revoke });
}
