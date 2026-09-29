import assert from "node:assert/strict";
import test from "node:test";

import { MAIA_PROTOCOL_VERSION } from "@maiaos/protocol";

import { MaiaClientError } from "../index.js";

import { createVoicePiRelayClient } from "./voice-pi-relay.js";

void test("voice Pi preview, relay, and reconcile forward exact authority", async () => {
  const previewParameters = {
    body: "Inspect the active Workspace.",
    commandId: "command_voice_sdk",
    expectedContextRevision: "3",
    expectedWorkspaceRevision: "7",
    workspaceId: "workspace_voice_sdk",
  } as const;
  const proof = "a".repeat(43);
  const sessionId = "session_voice_sdk";
  const parameters = { ...previewParameters, proof, sessionId } as const;
  const expiresAt = "2026-09-03T00:00:30.000Z";
  const seen: unknown[] = [];
  const makeClient = (mismatch: boolean) =>
    createVoicePiRelayClient({
      request(envelope) {
        const request = envelope.payload as { readonly method: string };
        seen.push(request);
        const workspaceId = mismatch
          ? "workspace_voice_other"
          : parameters.workspaceId;
        const authority = {
          commandId: parameters.commandId,
          contextRevision: parameters.expectedContextRevision,
          expiresAt,
          releaseQualified: false as const,
          schemaVersion: 2 as const,
          sessionId,
          workspaceId,
          workspaceRevision: parameters.expectedWorkspaceRevision,
        };
        let result: unknown = {
          commandId: parameters.commandId,
          contextRevision: parameters.expectedContextRevision,
          delivery: "new" as const,
          method: "voice.pi.relay" as const,
          receipt: {
            actorId: "actor_local_user",
            aggregateRevision: "1",
            commandId: parameters.commandId,
            createdAt: "2026-09-03T00:00:00.000Z",
            eventCursor: "1",
            method: "voice.pi.relay",
            receiptId: "receipt_voice_sdk",
            schemaVersion: 1 as const,
            state: "succeeded" as const,
            target: { id: parameters.sessionId, type: "session" },
            updatedAt: "2026-09-03T00:00:00.000Z",
          },
          releaseQualified: false as const,
          schemaVersion: 2 as const,
          sessionId: parameters.sessionId,
          workspaceId,
          workspaceRevision: parameters.expectedWorkspaceRevision,
        };
        if (request.method === "voice.pi.relay.preview")
          result = {
            ...authority,
            method: "voice.pi.relay.preview" as const,
            proof,
          };
        if (request.method === "voice.pi.relay.reconcile")
          result = {
            ...authority,
            method: "voice.pi.relay.reconcile" as const,
            state: "previewed" as const,
          };
        return Promise.resolve({
          correlationId: envelope.messageId,
          kind: "response" as const,
          messageId: "response_voice_sdk",
          payload: { ok: true as const, result },
          protocolVersion: MAIA_PROTOCOL_VERSION,
        });
      },
    });

  const client = makeClient(false);
  const preview = await client.previewVoiceToPi(previewParameters, {
    messageId: "request_voice_sdk_preview",
  });
  const result = await client.relayVoiceToPi(
    { ...parameters, proof: preview.proof, sessionId: preview.sessionId },
    { messageId: "request_voice_sdk" },
  );
  const reconciled = await client.reconcileVoiceToPi(
    { commandId: parameters.commandId },
    { messageId: "request_voice_sdk_reconcile" },
  );
  assert.equal(result.sessionId, parameters.sessionId);
  assert.equal(reconciled.state, "previewed");
  assert.deepEqual(
    seen.map((value) => (value as { readonly method: string }).method),
    ["voice.pi.relay.preview", "voice.pi.relay", "voice.pi.relay.reconcile"],
  );
  await assert.rejects(
    makeClient(true).previewVoiceToPi(previewParameters, {
      messageId: "request_voice_sdk_bad",
    }),
    (error: unknown) =>
      error instanceof MaiaClientError && error.code === "invalid_response",
  );
});
