import assert from "node:assert/strict";
import test from "node:test";

import { MAIA_PROTOCOL_VERSION } from "@maiaos/protocol";
import {
  VOICE_ORCHESTRATOR_TOOL_DEFINITIONS,
  type VoiceOrchestratorContextShowResult,
  type VoiceOrchestratorToolCallResult,
} from "@maiaos/protocol/voice-orchestrator";
import { Effect } from "effect";

import {
  createVoiceOrchestratorClient,
  type VoiceOrchestratorTransport,
} from "./voice-orchestrator.js";
import { voiceWire } from "./voice-wire-schema.js";

void test("voice SDK uses canonical strict protocol validation", () => {
  Effect.runSync(
    Effect.sync(() => {
      const parameters = {
        body: "Inspect the Workspace.",
        commandId: "command_voice",
        expectedContextRevision: "1",
        expectedWorkspaceRevision: "1",
        workspaceId: "workspace_voice",
      };
      assert.deepEqual(voiceWire.previewParameters(parameters), parameters);
      [" ", "a\u0000b", "é".repeat(2049)].forEach((body) => {
        assert.throws(() =>
          voiceWire.previewParameters({ ...parameters, body }),
        );
      });
      assert.throws(() =>
        voiceWire.previewParameters({ ...parameters, actorId: "actor_other" }),
      );
      [[], nullValue, { actorId: "actor_other" }].forEach((value) => {
        assert.throws(() => voiceWire.orchestratorContextParameters(value));
      });
      assert.throws(() =>
        voiceWire.orchestratorContextResult({
          ...contextResult,
          tools: [{ ...contextResult.tools[0], parameters: {} }],
        }),
      );
      assert.throws(() =>
        voiceWire.toolCall({
          args: { action: "status", utterance: "Execute this" },
          toolCallId: "call_voice",
          toolName: "maia",
        }),
      );
      const confirmation = {
        commandId: "command_voice",
        contextRevision: "1",
        expiresAt: "2026-09-03T00:00:30.000Z",
        method: "voice.pi.relay.preview",
        proof: "a".repeat(43),
        releaseQualified: false,
        schemaVersion: 2,
        sessionId: "session_voice",
        workspaceId: "workspace_voice",
        workspaceRevision: "1",
      };
      const result = {
        ...toolResult,
        interaction: {
          body: parameters.body,
          confirmation,
          kind: "confirmation-required",
        },
        modelResult: {
          action: "ask",
          error: nullValue,
          interaction: {
            applyMethod: "voice.pi.relay",
            kind: "confirmation-required",
            previewId: confirmation.commandId,
            requiresTrustedGesture: true,
          },
          receipt: nullValue,
          releaseQualified: false,
          schemaVersion: "maia.voice-tool-result/v1",
          status: "confirmation-required",
        },
      };
      assert.deepEqual(voiceWire.orchestratorToolResult(result), result);
      assert.throws(() =>
        voiceWire.orchestratorToolResult({
          ...result,
          interaction: {
            ...result.interaction,
            confirmation: { ...confirmation, commandId: "command_other" },
          },
        }),
      );
      const relay = {
        commandId: confirmation.commandId,
        contextRevision: "1",
        delivery: "new",
        method: "voice.pi.relay",
        receipt: {
          actorId: "actor_voice",
          aggregateRevision: "1",
          commandId: confirmation.commandId,
          createdAt: "2026-09-03T00:00:00.000Z",
          eventCursor: "1",
          method: "voice.pi.relay",
          receiptId: "receipt_voice",
          schemaVersion: 1,
          state: "succeeded",
          target: { id: confirmation.sessionId, type: "session" },
          updatedAt: "2026-09-03T00:00:00.000Z",
        },
        releaseQualified: false,
        schemaVersion: 2,
        sessionId: confirmation.sessionId,
        workspaceId: confirmation.workspaceId,
        workspaceRevision: "1",
      };
      assert.deepEqual(voiceWire.relayResult(relay), relay);
      assert.throws(() =>
        voiceWire.relayResult({
          ...relay,
          receipt: { ...relay.receipt, commandId: "command_other" },
        }),
      );
    }),
  );
});

const nullValue = JSON.parse("null") as null;

const contextResult: VoiceOrchestratorContextShowResult = {
  method: "voice.orchestrator.context.show",
  releaseQualified: false,
  schemaVersion: "maia.voice-orchestrator-context/v1",
  scope: {
    contextRevision: "3",
    id: "voice_scope_sdk_01",
    workspaceId: "workspace_sdk_01",
    workspaceRevision: "5",
  },
  systemPrompt: "Authoritative Maia Node voice prompt.",
  systemPromptSha256:
    "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  systemPromptVersion: 1,
  tools: VOICE_ORCHESTRATOR_TOOL_DEFINITIONS,
};

const toolResult: VoiceOrchestratorToolCallResult = {
  interaction: nullValue,
  method: "voice.orchestrator.tool.call",
  modelResult: {
    action: "status",
    data: {
      lifecycle: "ready",
      method: "node.status",
      processResources: {
        activeTrees: 0,
        admissionState: "available",
        cleanupUnknownTrees: 0,
        nextStep: "none",
        pressure: "healthy",
      },
      storageIntegrity: "ok",
    },
    error: nullValue,
    interaction: nullValue,
    receipt: nullValue,
    releaseQualified: false,
    schemaVersion: "maia.voice-tool-result/v1",
    status: "ok",
  },
  releaseQualified: false,
  schemaVersion: "maia.voice-orchestrator-call/v1",
  scopeId: contextResult.scope.id,
};

const successEnvelope = (messageId: string, result: unknown) => ({
  correlationId: messageId,
  kind: "response",
  messageId: `response_${messageId}`,
  payload: { ok: true, result },
  protocolVersion: MAIA_PROTOCOL_VERSION,
});

void test("voice orchestrator SDK methods use the typed local Node operations", async () => {
  const requests: unknown[] = [];
  const transport: VoiceOrchestratorTransport = {
    request: (envelope) => {
      requests.push(envelope.payload);
      const payload = envelope.payload as { readonly method?: string };
      return Promise.resolve(
        successEnvelope(
          envelope.messageId,
          payload.method === "voice.orchestrator.context.show"
            ? contextResult
            : toolResult,
        ),
      );
    },
  };
  const client = createVoiceOrchestratorClient(transport);
  const options = { messageId: "message_voice_sdk_01" };

  assert.deepEqual(
    await client.showVoiceOrchestratorContext({}, options),
    contextResult,
  );
  assert.deepEqual(
    await client.callVoiceOrchestratorTool(
      {
        call: {
          args: { action: "status" },
          toolCallId: "call_voice_sdk_01",
          toolName: "maia",
        },
        scopeId: contextResult.scope.id,
      },
      options,
    ),
    toolResult,
  );
  assert.deepEqual(requests, [
    { method: "voice.orchestrator.context.show", parameters: {} },
    {
      method: "voice.orchestrator.tool.call",
      parameters: {
        call: {
          args: { action: "status" },
          toolCallId: "call_voice_sdk_01",
          toolName: "maia",
        },
        scopeId: contextResult.scope.id,
      },
    },
  ]);
});

void test("voice orchestrator SDK rejects a response for another scope", async () => {
  const transport: VoiceOrchestratorTransport = {
    request: (envelope) =>
      Promise.resolve(
        successEnvelope(envelope.messageId, {
          ...toolResult,
          scopeId: "voice_scope_other",
        }),
      ),
  };
  const client = createVoiceOrchestratorClient(transport);

  await assert.rejects(
    client.callVoiceOrchestratorTool(
      {
        call: {
          args: { action: "status" },
          toolCallId: "call_voice_sdk_02",
          toolName: "maia",
        },
        scopeId: contextResult.scope.id,
      },
      { messageId: "message_voice_sdk_02" },
    ),
    /did not match/u,
  );
});

void test("voice orchestrator SDK validates envelopes and forwards cancellation", async () => {
  const controller = new AbortController();
  let observedSignal: AbortSignal | undefined;
  const client = createVoiceOrchestratorClient({
    request: (envelope, options) => {
      observedSignal = options?.signal;
      return Promise.resolve(
        successEnvelope(envelope.messageId, contextResult),
      );
    },
  });

  assert.deepEqual(
    await client.showVoiceOrchestratorContext(
      {},
      {
        messageId: "message_voice_sdk_subpath_01",
        signal: controller.signal,
      },
    ),
    contextResult,
  );
  assert.equal(observedSignal, controller.signal);
});
