import assert from "node:assert/strict";
import test from "node:test";

import { MAIA_PROTOCOL_VERSION } from "@maiaos/protocol";
import { Effect } from "effect";

import { createLocalNodeClient, MaiaClientError } from "../index.js";

const at = "2026-10-01T00:00:00.000Z";
const scope = { id: "project_01", kind: "project" } as const;
const grantId = `grant_${"a".repeat(32)}`;
const poolId = `pool_${"b".repeat(32)}`;
const digest = `sha256:${"c".repeat(64)}`;
const proof = "p".repeat(43);
const options = { messageId: "request_01" };
const grant = {
  connectionId: "connection_01",
  createdAt: at,
  grantId,
  revision: "1",
  schemaVersion: "maia.connection/v1",
  scope,
  state: "active",
  updatedAt: at,
} as const;
const pool = {
  createdAt: at,
  members: ["connection_01", "connection_02"],
  mode: "rotate",
  poolId,
  revision: "1",
  schemaVersion: "maia.connection/v1",
  scope,
  updatedAt: at,
} as const;
const receipt = (
  commandId: string,
  method: string,
  target: { readonly id: string; readonly type: string },
) => ({
  actorId: "actor_01",
  aggregateRevision: "1",
  commandId,
  createdAt: at,
  eventCursor: "1",
  method,
  receiptId: "receipt_01",
  schemaVersion: 1,
  state: "succeeded",
  target,
  updatedAt: at,
});
const issued = {
  actorId: "actor_01",
  expectedRevision: "0",
  expiresAt: "2026-10-01T00:00:30.000Z",
  inputDigest: digest,
  issuedAt: at,
  proof,
};

const grantInput = {
  commandId: "command_grant",
  connectionId: grant.connectionId,
  granted: true,
  scope,
} as const;
const grantConfirmInput = {
  ...grantInput,
  expectedRevision: "0",
  inputDigest: digest,
  proof,
} as const;
const grantPreviewed = {
  ...grantInput,
  ...issued,
  method: "connection.grant.set.preview",
};
const grantConfirmed = {
  actorId: "actor_01",
  commandId: grantInput.commandId,
  delivery: "new",
  expectedRevision: "0",
  grant,
  inputDigest: digest,
  method: "connection.grant.set.confirm",
  receipt: receipt(grantInput.commandId, "connection.grant.set.confirm", {
    id: grantId,
    type: "connection_grant",
  }),
};
const poolInput = {
  commandId: "command_pool",
  members: ["connection_02", "connection_01"],
  mode: "rotate",
  scope,
} as const;
const poolConfirmInput = {
  ...poolInput,
  expectedRevision: "0",
  inputDigest: digest,
  proof,
} as const;
const poolPreviewed = {
  ...poolInput,
  ...issued,
  method: "connection.pool.set.preview",
};
const poolConfirmed = {
  actorId: "actor_01",
  commandId: poolInput.commandId,
  delivery: "new",
  expectedRevision: "0",
  inputDigest: digest,
  method: "connection.pool.set.confirm",
  pool,
  receipt: receipt(poolInput.commandId, "connection.pool.set.confirm", {
    id: poolId,
    type: "connection_pool",
  }),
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
const isInvalid = (error: unknown): boolean =>
  error instanceof MaiaClientError && error.code === "invalid_response";
const isUnknownOutcome = (error: unknown): boolean =>
  error instanceof MaiaClientError && error.code === "outcome_unknown";

void test("connection grant SDK maps list, preview and confirm", async () => {
  const seen: unknown[] = [];
  const listed = {
    items: [grant],
    method: "connection.grant.list",
  };
  const listInput = { connectionId: grant.connectionId, limit: 10, scope };
  assert.deepEqual(
    await clientFor(listed, seen).listConnectionGrants(listInput, options),
    listed,
  );
  assert.deepEqual(
    await clientFor(grantPreviewed, seen).previewConnectionGrant(
      grantInput,
      options,
    ),
    grantPreviewed,
  );
  assert.deepEqual(
    await clientFor(grantConfirmed, seen).confirmConnectionGrant(
      grantConfirmInput,
      options,
    ),
    grantConfirmed,
  );
  assert.deepEqual(seen, [
    { method: "connection.grant.list", parameters: listInput },
    { method: "connection.grant.set.preview", parameters: grantInput },
    {
      method: "connection.grant.set.confirm",
      parameters: grantConfirmInput,
    },
  ]);
});

void test("connection grant SDK refuses an echo that differs from the request", async () => {
  const other = { id: "project_other", kind: "project" } as const;
  await assert.rejects(
    clientFor({
      items: [{ ...grant, scope: other }],
      method: "connection.grant.list",
    }).listConnectionGrants({ limit: 10, scope }, options),
    isInvalid,
  );
  await assert.rejects(
    clientFor({
      items: [{ ...grant, connectionId: "connection_other" }],
      method: "connection.grant.list",
    }).listConnectionGrants(
      { connectionId: grant.connectionId, limit: 10 },
      options,
    ),
    isInvalid,
  );
  await assert.rejects(
    clientFor({
      items: [grant, { ...grant, grantId: `grant_${"e".repeat(32)}` }],
      method: "connection.grant.list",
    }).listConnectionGrants({ limit: 1 }, options),
    isInvalid,
  );
  await assert.rejects(
    clientFor({ ...grantPreviewed, granted: false }).previewConnectionGrant(
      grantInput,
      options,
    ),
    isInvalid,
  );
  await assert.rejects(
    clientFor({ ...grantPreviewed, scope: other }).previewConnectionGrant(
      grantInput,
      options,
    ),
    isInvalid,
  );
  // A confirmation that stored the opposite state, scope or Connection is not trusted.
  await assert.rejects(
    clientFor({
      ...grantConfirmed,
      expectedRevision: "1",
      grant: { ...grant, revision: "2", state: "revoked" },
      receipt: {
        ...grantConfirmed.receipt,
        aggregateRevision: "2",
      },
    }).confirmConnectionGrant(
      { ...grantConfirmInput, expectedRevision: "1" },
      options,
    ),
    isUnknownOutcome,
  );
  await assert.rejects(
    clientFor({
      ...grantConfirmed,
      grant: { ...grant, scope: other },
    }).confirmConnectionGrant(grantConfirmInput, options),
    isUnknownOutcome,
  );
  await assert.rejects(
    clientFor({
      ...grantConfirmed,
      inputDigest: `sha256:${"d".repeat(64)}`,
    }).confirmConnectionGrant(grantConfirmInput, options),
    isUnknownOutcome,
  );
});

void test("connection pool SDK maps list, preview and confirm, comparing members as a set", async () => {
  const seen: unknown[] = [];
  const listed = { items: [pool], method: "connection.pool.list" };
  assert.deepEqual(
    await clientFor(listed, seen).listConnectionPools(
      { limit: 10, scope },
      options,
    ),
    listed,
  );
  // The Node returns members in its own order; the request order does not matter.
  assert.deepEqual(
    await clientFor(poolPreviewed, seen).previewConnectionPool(
      { ...poolInput, members: ["connection_01", "connection_02"] },
      options,
    ),
    poolPreviewed,
  );
  assert.deepEqual(
    await clientFor(poolConfirmed, seen).confirmConnectionPool(
      poolConfirmInput,
      options,
    ),
    poolConfirmed,
  );
  assert.deepEqual(
    seen.map((payload) => (payload as { method: string }).method),
    [
      "connection.pool.list",
      "connection.pool.set.preview",
      "connection.pool.set.confirm",
    ],
  );
});

void test("connection pool SDK refuses an echo that differs from the request", async () => {
  await assert.rejects(
    clientFor({
      ...poolPreviewed,
      members: ["connection_01"],
      mode: "single",
    }).previewConnectionPool(poolInput, options),
    isInvalid,
  );
  await assert.rejects(
    clientFor({
      ...poolPreviewed,
      members: [],
      mode: "off",
    }).previewConnectionPool(poolInput, options),
    isInvalid,
  );
  await assert.rejects(
    clientFor({
      ...poolConfirmed,
      pool: { ...pool, members: ["connection_01", "connection_03"] },
    }).confirmConnectionPool(poolConfirmInput, options),
    isUnknownOutcome,
  );
  await assert.rejects(
    clientFor({
      ...poolConfirmed,
      pool: { ...pool, scope: { id: "project_other", kind: "project" } },
    }).confirmConnectionPool(poolConfirmInput, options),
    isUnknownOutcome,
  );
  await assert.rejects(
    clientFor({
      items: [{ ...pool, scope: { id: "project_other", kind: "project" } }],
      method: "connection.pool.list",
    }).listConnectionPools({ limit: 10, scope }, options),
    isInvalid,
  );
});
