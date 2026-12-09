import assert from "node:assert/strict";
import test from "node:test";

import { MAIA_PROTOCOL_VERSION } from "@maiaos/protocol";
import { Effect } from "effect";

import { createLocalNodeClient, MaiaClientError } from "../index.js";

const path = "/backups/node.maia-snapshot";
const manifest = {
  counts: { sessions: 2 },
  createdAt: "2026-12-08T10:00:00.000Z",
  excluded: ["secret-values"],
  format: "maia.node-snapshot/v1",
  nodeVersion: "0.1.0-canary.240",
  payload: { bytes: 4096, digest: `sha256:${"b".repeat(64)}` },
  schemaVersion: 146,
} as const;
const createResult = {
  bytes: 4400,
  manifest,
  method: "node.snapshot.create",
  path,
} as const;
const confirmation = {
  commandId: "command_restore_01",
  digest: manifest.payload.digest,
  inputDigest: "c".repeat(64),
  proof: "p".repeat(43),
  revision: "0",
  validUntil: "2026-12-08T10:05:00.000Z",
} as const;
const previewResult = {
  ...confirmation,
  current: {
    counts: { sessions: 3 },
    nodeVersion: "0.1.0-canary.240",
    schemaVersion: 146,
  },
  liveSessions: [],
  manifest,
  method: "node.snapshot.restore.preview",
  migrates: false,
  path,
} as const;
const confirmResult = {
  digest: manifest.payload.digest,
  method: "node.snapshot.restore.confirm",
  path,
  receiptId: `receipt_${"d".repeat(32)}`,
  replayed: false,
  secretsToReEnter: [{ id: "deploy-token", name: "value", scope: "named" }],
  state: "staged",
} as const;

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

void test("Node snapshot SDK maps the create, the restore preview and its confirmation losslessly", async () => {
  const seen: unknown[] = [];
  assert.deepEqual(
    await clientFor(createResult, seen).createNodeSnapshot({ path }, options),
    createResult,
  );
  assert.deepEqual(
    await clientFor(previewResult, seen).previewNodeSnapshotRestore(
      { commandId: confirmation.commandId, path },
      options,
    ),
    previewResult,
  );
  assert.deepEqual(
    await clientFor(confirmResult, seen).confirmNodeSnapshotRestore(
      { ...confirmation, path },
      options,
    ),
    confirmResult,
  );
  assert.deepEqual(seen, [
    { method: "node.snapshot.create", parameters: { path } },
    {
      method: "node.snapshot.restore.preview",
      parameters: { commandId: confirmation.commandId, path },
    },
    {
      method: "node.snapshot.restore.confirm",
      parameters: { ...confirmation, path },
    },
  ]);
});

void test("Node snapshot SDK refuses a response that names another file", async () => {
  await assert.rejects(
    clientFor({ ...createResult, path: "/elsewhere" }).createNodeSnapshot(
      { path },
      options,
    ),
    (error: unknown) =>
      error instanceof MaiaClientError && error.code === "invalid_response",
  );
  await assert.rejects(
    clientFor({
      ...previewResult,
      path: "/elsewhere",
    }).previewNodeSnapshotRestore(
      { commandId: confirmation.commandId, path },
      options,
    ),
    (error: unknown) =>
      error instanceof MaiaClientError && error.code === "invalid_response",
  );
  await assert.rejects(
    clientFor({
      ...confirmResult,
      path: "/elsewhere",
    }).confirmNodeSnapshotRestore({ ...confirmation, path }, options),
    (error: unknown) =>
      error instanceof MaiaClientError && error.code === "invalid_response",
  );
});
