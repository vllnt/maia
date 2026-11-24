import { describe, expect, it } from "vitest";

import { MAIA_PROTOCOL_VERSION } from "../envelope/index.js";
import { MAIA_FEATURE_OPERATIONS } from "../feature/index.js";
import {
  localNodeRequestPayloadSchema,
  NODE_API_OPERATION_REGISTRY,
  nodeApiHttpRequestSchema,
  RECEIPT_LIST_FILTER_METHODS,
} from "../local-node/index.js";

import {
  voiceManagedTurnConfirmParametersSchema,
  voiceManagedTurnPreviewParametersSchema,
  voiceManagedTurnPreviewResultSchema,
} from "./managed-turn-contract.js";

const parameters = {
  expectedSessionRevision: "1",
  projectId: "project_managed",
  scopeId: "voice_scope_managed",
  sessionId: "session_managed",
  systemPromptSha256: `sha256:${"a".repeat(64)}`,
  toolCallId: "call_managed",
  utterance: "Explain the project",
};
const confirmation = {
  action: "turn.send",
  commandId: "managed_voice_command",
  inputDigest: "b".repeat(64),
  proof: "c".repeat(43),
  sessionId: parameters.sessionId,
};
describe("managed voice public contract", () => {
  it("registers strict bounded HTTP operations without caller authority", () => {
    (
      ["voice.managed-turn.preview", "voice.managed-turn.confirm"] as const
    ).forEach((method) => {
      const input = method.endsWith("confirm")
        ? { ...parameters, confirmation }
        : parameters;
      const payload = { method, parameters: input };
      expect(localNodeRequestPayloadSchema.parse(payload)).toEqual(payload);
      const envelope = {
        kind: "request",
        messageId: "request_managed",
        payload,
        protocolVersion: MAIA_PROTOCOL_VERSION,
      };
      expect(nodeApiHttpRequestSchema.parse(envelope)).toEqual(envelope);
      expect(JSON.stringify(NODE_API_OPERATION_REGISTRY)).toContain(method);
      [
        { actorId: "actor_other" },
        { expiresAt: "2026-01-01T00:00:00.000Z" },
        { commandId: "caller_command" },
        { voice: {} },
      ].forEach((extra) => {
        expect(
          localNodeRequestPayloadSchema.safeParse({
            method,
            parameters: { ...input, ...extra },
          }).success,
        ).toBe(false);
      });
    });
    [
      { utterance: " " },
      { utterance: "é".repeat(4096) },
      { utterance: "a\0b" },
      { expectedSessionRevision: "0" },
      { systemPromptSha256: "wrong" },
    ].forEach((extra) => {
      expect(
        voiceManagedTurnPreviewParametersSchema.safeParse({
          ...parameters,
          ...extra,
        }).success,
      ).toBe(false);
    });
    expect(
      voiceManagedTurnConfirmParametersSchema.safeParse({
        ...parameters,
        confirmation: { ...confirmation, actorId: "actor_other" },
      }).success,
    ).toBe(false);
    expect(
      voiceManagedTurnConfirmParametersSchema.safeParse(parameters).success,
    ).toBe(false);
  });
  it("bounds versioned preview output and exposes no model confirmation or false receipt", () => {
    const result = {
      commandId: confirmation.commandId,
      contextRevision: "1",
      expectedSessionRevision: "1",
      expiresAt: "2026-09-03T00:00:30.000Z",
      inputDigest: confirmation.inputDigest,
      kind: "confirmation-required",
      method: "voice.managed-turn.preview",
      projectId: parameters.projectId,
      proof: confirmation.proof,
      releaseQualified: false,
      schemaVersion: "maia.voice-managed-turn/v1",
      sessionId: parameters.sessionId,
      target: "pi-managed",
      turnInput: parameters.utterance,
      voiceSessionId: parameters.scopeId,
      workspaceId: "workspace_managed",
      workspaceRevision: "1",
    };
    expect(voiceManagedTurnPreviewResultSchema.parse(result)).toEqual(result);
    expect(
      voiceManagedTurnPreviewResultSchema.safeParse({
        ...result,
        actorId: "actor_other",
      }).success,
    ).toBe(false);
    expect(
      voiceManagedTurnPreviewResultSchema.safeParse({
        ...result,
        schemaVersion: "maia.voice-managed-turn/v2",
      }).success,
    ).toBe(false);
    const entry = MAIA_FEATURE_OPERATIONS.find(
      ({ method }) => method === "voice.managed-turn.confirm",
    );
    expect(entry?.projections).toEqual({
      agent: expect.objectContaining({ access: "human-only" }),
      cli: false,
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      paired: true,
      voice: false,
    });
    expect(entry?.policy).toMatchObject({
      confirmation: "trusted-client-required",
      receipt: "required",
      receiptMethod: "turn.send",
    });
    expect(RECEIPT_LIST_FILTER_METHODS).not.toContain(
      "voice.managed-turn.confirm",
    );
  });
});
