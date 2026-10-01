import assert from "node:assert/strict";
import test from "node:test";

import { MAIA_PROTOCOL_VERSION } from "@maiaos/protocol";
import { Effect } from "effect";

import { createLocalNodeClient, MaiaClientError } from "../index.js";

const at = "2026-10-01T12:00:00.000Z";
const lease = {
  expiresAt: "2026-10-01T12:15:00.000Z",
  grantedAt: at,
  leaseId: "port_lease_01",
  owner: { kind: "session", sessionId: "session_01" },
  ports: [41_000, 41_001],
  purpose: "dev-server",
  revision: "1",
  schemaVersion: "maia.port-lease/v1",
  state: "active",
  updatedAt: at,
} as const;
const receipt = (commandId: string, method: string, revision: string) => ({
  actorId: "actor_local_user",
  aggregateRevision: revision,
  commandId,
  createdAt: at,
  eventCursor: "1",
  method,
  receiptId: "receipt_01",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: lease.leaseId, type: "port_lease" },
  updatedAt: at,
});
const acquireInput = {
  commandId: "command_01",
  count: 2,
  purpose: "dev-server",
  sessionId: "session_01",
} as const;
const acquired = {
  commandId: acquireInput.commandId,
  delivery: "new",
  lease,
  method: "port.lease.acquire",
  receipt: receipt(acquireInput.commandId, "port.lease.acquire", "1"),
};
const renewInput = {
  commandId: "command_02",
  expectedRevision: "1",
  leaseId: lease.leaseId,
} as const;
const renewed = {
  commandId: renewInput.commandId,
  delivery: "new",
  expectedRevision: "1",
  lease: { ...lease, expiresAt: "2026-10-01T12:20:00.000Z", revision: "2" },
  method: "port.lease.renew",
  receipt: receipt(renewInput.commandId, "port.lease.renew", "2"),
};
const releaseInput = { commandId: "command_03", leaseId: lease.leaseId };
const released = {
  commandId: releaseInput.commandId,
  delivery: "new",
  lease: {
    ...lease,
    endReason: "owner_released",
    revision: "3",
    state: "released",
  },
  method: "port.lease.release",
  receipt: receipt(releaseInput.commandId, "port.lease.release", "3"),
};
const listed = {
  items: [
    {
      lease,
      probes: [
        { inUse: true, port: 41_000 },
        { inUse: false, port: 41_001 },
      ],
    },
  ],
  method: "port.lease.list",
  range: { end: 41_999, start: 41_000 },
};

const clientFor = (result: unknown, seen: unknown[] = []) =>
  createLocalNodeClient({
    request: (envelope) => {
      seen.push(envelope.payload);
      return Effect.runPromise(
        Effect.succeed({
          correlationId: envelope.messageId,
          kind: "response" as const,
          messageId: "response_01",
          payload: { ok: true as const, result },
          protocolVersion: MAIA_PROTOCOL_VERSION,
        }),
      );
    },
  });
const options = { messageId: "request_01" };

void test("port lease SDK maps four operations losslessly", async () => {
  const seen: unknown[] = [];
  assert.deepEqual(
    await clientFor(acquired, seen).acquirePortLease(acquireInput, options),
    acquired,
  );
  assert.deepEqual(
    await clientFor(renewed, seen).renewPortLease(renewInput, options),
    renewed,
  );
  assert.deepEqual(
    await clientFor(released, seen).releasePortLease(releaseInput, options),
    released,
  );
  assert.deepEqual(
    await clientFor(listed, seen).listPortLeases(
      { limit: 8, sessionId: "session_01" },
      options,
    ),
    listed,
  );
  assert.deepEqual(seen, [
    { method: "port.lease.acquire", parameters: acquireInput },
    { method: "port.lease.renew", parameters: renewInput },
    { method: "port.lease.release", parameters: releaseInput },
    {
      method: "port.lease.list",
      parameters: { limit: 8, sessionId: "session_01" },
    },
  ]);
});

const isOutcomeUnknown = (error: unknown): boolean =>
  error instanceof MaiaClientError && error.code === "outcome_unknown";
const isInvalidResponse = (error: unknown): boolean =>
  error instanceof MaiaClientError && error.code === "invalid_response";

void test("port lease SDK treats a mismatched mutation echo as an unknown outcome", async () => {
  await assert.rejects(
    clientFor(acquired).acquirePortLease(
      { ...acquireInput, count: 1 },
      options,
    ),
    isOutcomeUnknown,
  );
  await assert.rejects(
    clientFor(acquired).acquirePortLease(
      { commandId: "command_01", count: 2, purpose: "dev-server" },
      options,
    ),
    isOutcomeUnknown,
  );
  await assert.rejects(
    clientFor(renewed).renewPortLease(
      { ...renewInput, expectedRevision: "2" },
      options,
    ),
    isOutcomeUnknown,
  );
  await assert.rejects(
    clientFor(released).releasePortLease(
      { ...releaseInput, leaseId: "port_lease_02" },
      options,
    ),
    isOutcomeUnknown,
  );
});

void test("port lease SDK rejects a list for another Session", async () => {
  await assert.rejects(
    clientFor(listed).listPortLeases(
      { limit: 8, sessionId: "session_02" },
      options,
    ),
    isInvalidResponse,
  );
  await assert.rejects(
    clientFor({ ...listed, nextCursor: "cursor_01" }).listPortLeases(
      { afterCursor: "cursor_01", limit: 8 },
      options,
    ),
    isInvalidResponse,
  );
});
