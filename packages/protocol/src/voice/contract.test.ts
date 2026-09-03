import assert from "node:assert/strict";

import { test } from "vitest";

import { MAIA_PROTOCOL_VERSION } from "../envelope.js";
import {
  localNodeRequestChannel,
  localNodeRequestPayloadSchema,
  localNodeSuccessResultSchema,
} from "../local-node/contract.js";

import {
  MAX_VOICE_PI_RELAY_BODY_BYTES,
  VOICE_SCHEMA_VERSION,
  voicePiRelayParametersSchema,
  voicePiRelayResultSchema,
} from "./contract.js";

const parameters = {
  body: "Inspect the selected Workspace and report status.",
  commandId: "command_voice_relay_01",
  expectedContextRevision: "7",
  expectedWorkspaceRevision: "9",
  sessionId: "session_pi_01",
  workspaceId: "workspace_01",
} as const;

const receipt = {
  actorId: "actor_local_user",
  aggregateRevision: "1",
  commandId: parameters.commandId,
  createdAt: "2026-09-03T00:00:00.000Z",
  eventCursor: "25",
  method: "voice.pi.relay",
  receiptId: "receipt_voice_relay_01",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: parameters.sessionId, type: "session" },
  updatedAt: "2026-09-03T00:00:00.000Z",
} as const;

const result = {
  commandId: parameters.commandId,
  contextRevision: "7",
  delivery: "new",
  method: "voice.pi.relay",
  receipt,
  releaseQualified: false,
  schemaVersion: VOICE_SCHEMA_VERSION,
  sessionId: parameters.sessionId,
  workspaceId: parameters.workspaceId,
  workspaceRevision: "10",
} as const;

test("voice Pi relay parameters are exact, bounded, and identity-fenced", () => {
  assert.deepEqual(voicePiRelayParametersSchema.parse(parameters), parameters);
  assert.equal(
    new TextEncoder().encode("é".repeat(MAX_VOICE_PI_RELAY_BODY_BYTES / 2))
      .byteLength,
    MAX_VOICE_PI_RELAY_BODY_BYTES,
  );
  assert.equal(
    voicePiRelayParametersSchema.safeParse({
      ...parameters,
      body: "é".repeat(MAX_VOICE_PI_RELAY_BODY_BYTES / 2),
    }).success,
    true,
  );
  [
    { ...parameters, body: "" },
    { ...parameters, body: " \n" },
    { ...parameters, body: "hello\0world" },
    { ...parameters, body: `${"a".repeat(MAX_VOICE_PI_RELAY_BODY_BYTES)}é` },
    { ...parameters, expectedContextRevision: "0" },
    { ...parameters, expectedWorkspaceRevision: "0" },
    { ...parameters, actorId: "caller_selected" },
    { ...parameters, repositoryPath: "/private/repository" },
    { ...parameters, credential: "must_not_cross_protocol" },
    { ...parameters, audio: "base64" },
  ].forEach((rejected) => {
    assert.equal(
      voicePiRelayParametersSchema.safeParse(rejected).success,
      false,
    );
  });
});

test("voice Pi relay result is credential-free and receipt-correlated", () => {
  assert.deepEqual(voicePiRelayResultSchema.parse(result), result);
  [
    { ...result, releaseQualified: true },
    { ...result, commandId: "command_other" },
    { ...result, receipt: { ...receipt, method: "turn.send" } },
    {
      ...result,
      receipt: {
        ...receipt,
        target: { ...receipt.target, id: "session_other" },
      },
    },
    {
      ...result,
      receipt: { ...receipt, target: { ...receipt.target, type: "workspace" } },
    },
    { ...result, bearerToken: "secret" },
  ].forEach((rejected) => {
    assert.equal(voicePiRelayResultSchema.safeParse(rejected).success, false);
  });
});

test("voice Pi relay participates in the exact ordinary local-node contract", () => {
  const request = {
    method: "voice.pi.relay",
    parameters,
  } as const;
  assert.deepEqual(localNodeRequestPayloadSchema.parse(request), request);
  assert.equal(localNodeRequestChannel(request), "ordinary");
  assert.deepEqual(localNodeSuccessResultSchema.parse(result), result);
  assert.throws(() =>
    localNodeRequestPayloadSchema.parse({
      ...request,
      protocolVersion: MAIA_PROTOCOL_VERSION,
    }),
  );
});
