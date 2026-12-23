import assert from "node:assert/strict";
import test from "node:test";

import { MAIA_PROTOCOL_VERSION } from "@maiaos/protocol";
import { Effect, Ref } from "effect";

import { createLocalNodeClient, MaiaClientError } from "../../index.js";

void test("managed voice SDK rejects caller authority and mismatched results", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const parameters = {
        expectedSessionRevision: "1",
        projectId: "project_managed",
        scopeId: "voice_scope_managed",
        sessionId: "session_managed",
        systemPromptSha256: `sha256:${"a".repeat(64)}`,
        toolCallId: "call_managed",
        utterance: "Explain",
      };
      const calls = yield* Ref.make(0);
      const client = createLocalNodeClient({
        request: (envelope) =>
          Effect.runPromise(
            Effect.gen(function* () {
              yield* Ref.update(calls, (count) => count + 1);
              return {
                correlationId: envelope.messageId,
                kind: "response" as const,
                messageId: "response_managed",
                payload: {
                  ok: true as const,
                  result: {
                    commandId: "managed_voice_command",
                    contextRevision: "1",
                    expectedSessionRevision: "1",
                    expiresAt: "2026-09-03T00:00:30.000Z",
                    inputDigest: "b".repeat(64),
                    kind: "confirmation-required",
                    method: "voice.managed-turn.preview",
                    projectId: parameters.projectId,
                    proof: "c".repeat(43),
                    releaseQualified: false,
                    schemaVersion: "maia.voice-managed-turn/v1",
                    sessionId: "session_wrong",
                    target: "pi-managed",
                    turnInput: parameters.utterance,
                    voiceSessionId: parameters.scopeId,
                    workspaceId: "workspace_managed",
                    workspaceRevision: "1",
                  },
                },
                protocolVersion: MAIA_PROTOCOL_VERSION,
              };
            }),
          ),
      });
      const request = (input: typeof parameters) =>
        Effect.tryPromise({
          catch: (error) => error,
          try: () =>
            client.previewVoiceManagedTurn(input, {
              messageId: "request_managed",
            }),
        }).pipe(Effect.flip);
      const invalid = yield* request({
        ...parameters,
        actorId: "actor_other",
      } as typeof parameters);
      assert.ok(invalid instanceof MaiaClientError);
      assert.equal(invalid.code, "invalid_request");
      assert.equal(yield* Ref.get(calls), 0);
      const mismatch = yield* request(parameters);
      assert.ok(mismatch instanceof MaiaClientError);
      assert.equal(mismatch.code, "invalid_response");
      assert.equal(yield* Ref.get(calls), 1);
    }),
  ));
