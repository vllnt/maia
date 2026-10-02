import assert from "node:assert/strict";

import { test } from "vitest";

import { MAIA_PROTOCOL_VERSION } from "../envelope/index.js";
import {
  localNodeRequestChannel,
  localNodeRequestPayloadSchema,
  localNodeSuccessResultSchema,
} from "../local-node/index.js";

import { MAX_VOICE_PI_RELAY_BODY_BYTES } from "./policy.js";
import {
  voicePiRelayParametersSchema,
  voicePiRelayPreviewParametersSchema,
  voicePiRelayPreviewResultSchema,
  voicePiRelayReconcileParametersSchema,
  voicePiRelayReconcileResultSchema,
  voicePiRelayResultSchema,
} from "./relay-contract.js";
import { VOICE_SCHEMA_VERSION } from "./version.js";

const previewParameters = {
  body: "Inspect the selected Workspace and report status.",
  commandId: "command_voice_relay_01",
  expectedContextRevision: "7",
  expectedWorkspaceRevision: "9",
  workspaceId: "workspace_01",
} as const;
const proof = "a".repeat(43);
const parameters = {
  ...previewParameters,
  proof,
  sessionId: "session_pi_01",
} as const;
const expiresAt = "2026-09-03T00:00:30.000Z";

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
  workspaceRevision: "9",
} as const;

const previewResult = {
  commandId: parameters.commandId,
  contextRevision: "7",
  expiresAt,
  method: "voice.pi.relay.preview",
  proof,
  releaseQualified: false,
  schemaVersion: VOICE_SCHEMA_VERSION,
  sessionId: parameters.sessionId,
  workspaceId: parameters.workspaceId,
  workspaceRevision: "9",
} as const;

const reconcileResult = {
  commandId: parameters.commandId,
  contextRevision: "7",
  expiresAt,
  method: "voice.pi.relay.reconcile",
  releaseQualified: false,
  schemaVersion: VOICE_SCHEMA_VERSION,
  sessionId: parameters.sessionId,
  state: "previewed",
  workspaceId: parameters.workspaceId,
  workspaceRevision: "9",
} as const;

test("voice Pi relay preview is exact, bounded, and resolves Session identity server-side", () => {
  assert.deepEqual(
    voicePiRelayPreviewParametersSchema.parse(previewParameters),
    previewParameters,
  );
  assert.equal(
    new TextEncoder().encode("é".repeat(MAX_VOICE_PI_RELAY_BODY_BYTES / 2))
      .byteLength,
    MAX_VOICE_PI_RELAY_BODY_BYTES,
  );
  assert.equal(
    voicePiRelayPreviewParametersSchema.safeParse({
      ...previewParameters,
      body: "é".repeat(MAX_VOICE_PI_RELAY_BODY_BYTES / 2),
    }).success,
    true,
  );
  [
    { ...previewParameters, body: "" },
    { ...previewParameters, body: " \n" },
    { ...previewParameters, body: "hello\0world" },
    {
      ...previewParameters,
      body: `${"a".repeat(MAX_VOICE_PI_RELAY_BODY_BYTES)}é`,
    },
    { ...previewParameters, expectedContextRevision: "0" },
    { ...previewParameters, expectedWorkspaceRevision: "0" },
    { ...previewParameters, sessionId: "caller_selected" },
    { ...previewParameters, actorId: "caller_selected" },
    { ...previewParameters, repositoryPath: "/private/repository" },
    { ...previewParameters, credential: "must_not_cross_protocol" },
    { ...previewParameters, audio: "base64" },
  ].forEach((rejected) => {
    assert.equal(
      voicePiRelayPreviewParametersSchema.safeParse(rejected).success,
      false,
    );
  });
});

test("voice Pi relay requires the exact preview proof and resolved Session", () => {
  assert.deepEqual(voicePiRelayParametersSchema.parse(parameters), parameters);
  [
    { ...parameters, proof: proof.slice(1) },
    { ...parameters, proof: `${proof.slice(1)}=` },
    { ...parameters, proof: `${proof.slice(1)}+` },
    { ...parameters, sessionId: undefined },
  ].forEach((rejected) => {
    assert.equal(
      voicePiRelayParametersSchema.safeParse(rejected).success,
      false,
    );
  });
});

test("voice Pi relay public results omit body, proof, and private identity", () => {
  assert.deepEqual(
    voicePiRelayPreviewResultSchema.parse(previewResult),
    previewResult,
  );
  assert.deepEqual(voicePiRelayResultSchema.parse(result), result);
  assert.deepEqual(
    voicePiRelayReconcileResultSchema.parse(reconcileResult),
    reconcileResult,
  );
  assert.deepEqual(
    voicePiRelayReconcileParametersSchema.parse({
      commandId: parameters.commandId,
    }),
    { commandId: parameters.commandId },
  );
  assert.equal(
    voicePiRelayPreviewResultSchema.safeParse({
      ...previewResult,
      expiresAt: "2026-99-99T00:00:30.000Z",
    }).success,
    false,
  );
  [
    { ...reconcileResult, body: previewParameters.body },
    { ...reconcileResult, proof },
    { ...reconcileResult, piSessionId: "private_runtime_session" },
    { ...reconcileResult, activationCommandId: "private_generation" },
  ].forEach((rejected) => {
    assert.equal(
      voicePiRelayReconcileResultSchema.safeParse(rejected).success,
      false,
    );
  });
  assert.equal(
    voicePiRelayResultSchema.safeParse({
      ...result,
      commandId: "command_other",
    }).success,
    false,
  );
});

test("all voice Pi relay methods participate in the exact ordinary local-node contract", () => {
  const requests = [
    { method: "voice.pi.relay.preview", parameters: previewParameters },
    { method: "voice.pi.relay", parameters },
    {
      method: "voice.pi.relay.reconcile",
      parameters: { commandId: parameters.commandId },
    },
  ] as const;
  assert.deepEqual(
    requests.map((request) => ({
      channel: localNodeRequestChannel(request),
      request: localNodeRequestPayloadSchema.parse(request),
    })),
    requests.map((request) => ({ channel: "ordinary", request })),
  );
  [previewResult, result, reconcileResult].forEach((value) => {
    assert.deepEqual(localNodeSuccessResultSchema.parse(value), value);
  });
  assert.throws(() =>
    localNodeRequestPayloadSchema.parse({
      ...requests[0],
      protocolVersion: MAIA_PROTOCOL_VERSION,
    }),
  );
});
