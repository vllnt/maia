import assert from "node:assert/strict";
import test from "node:test";

import { MAIA_PROTOCOL_VERSION } from "@maiaos/protocol";

import { createLocalNodeClient } from "../index.js";

void test("routes typed initial execution placement operations", async () => {
  const methods: string[] = [];
  const recordedAt = "2026-08-21T00:00:00.000Z";
  const placement = {
    authority: { reason: "local_provider_unbound", status: "unavailable" },
    createdAt: recordedAt,
    fencingEpoch: "1",
    id: "placement_01",
    instanceId: "exec_01",
    instanceRevision: "1",
    kind: "session",
    lease: {
      reason: "worker_lease_unimplemented",
      status: "unavailable",
    },
    profileId: "execution_profile_local_host",
    profileRevision: "1",
    revision: "1",
    schemaVersion: "maia.execution-placement/v1alpha1",
    selection: {
      id: "placement_policy_local_default",
      kind: "policy",
      revision: "1",
      source: "node-default",
    },
    sessionId: "session_01",
    sessionRevision: "1",
    state: "current",
    updatedAt: recordedAt,
    workspaceId: "workspace_01",
    workspaceRevision: "2",
  } as const;
  const client = createLocalNodeClient({
    request(envelope) {
      const method = (envelope.payload as { readonly method: string }).method;
      methods.push(method);
      const result =
        method === "execution.placement.create"
          ? {
              delivery: "new",
              method,
              placement,
              receipt: {
                actorId: "actor_local_user",
                aggregateRevision: "1",
                commandId: "command_place",
                createdAt: recordedAt,
                eventCursor: "1",
                method,
                receiptId: "receipt_place",
                schemaVersion: 1,
                state: "succeeded",
                target: {
                  id: placement.id,
                  type: "execution-placement",
                },
                updatedAt: recordedAt,
              },
            }
          : { method, placement };
      return Promise.resolve({
        correlationId: envelope.messageId,
        kind: "response",
        messageId: `response_${String(methods.length)}`,
        payload: { ok: true, result },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
    },
  });
  await client.createExecutionPlacement(
    {
      commandId: "command_place",
      expectedFencingEpoch: "0",
      expectedInstanceRevision: "1",
      expectedPlacementRevision: "0",
      expectedSessionRevision: "1",
      expectedWorkspaceRevision: "2",
      instanceId: "exec_01",
      sessionId: "session_01",
    },
    { messageId: "request_create" },
  );
  await client.showExecutionPlacement(
    { kind: "session", ownerId: "session_01" },
    { messageId: "request_show" },
  );
  await assert.rejects(
    client.showExecutionPlacement(
      { kind: "session", ownerId: "session_other" },
      { messageId: "request_show_mismatch" },
    ),
    { code: "invalid_response" },
  );
  await assert.rejects(
    client.createExecutionPlacement(
      {
        commandId: "command_place_snapshot_mismatch",
        expectedFencingEpoch: "0",
        expectedInstanceRevision: "1",
        expectedPlacementRevision: "0",
        expectedSessionRevision: "1",
        expectedWorkspaceRevision: "3",
        instanceId: "exec_01",
        sessionId: "session_01",
      },
      { messageId: "request_create_snapshot_mismatch" },
    ),
    { code: "invalid_response" },
  );
  assert.deepEqual(methods, [
    "execution.placement.create",
    "execution.placement.show",
    "execution.placement.show",
    "execution.placement.create",
  ]);
});
