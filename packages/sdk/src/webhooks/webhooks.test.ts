import assert from "node:assert/strict";
import test from "node:test";

import { MAIA_PROTOCOL_VERSION } from "@maiaos/protocol";
import { Effect } from "effect";

import { createLocalNodeClient, MaiaClientError } from "../index.js";

const at = "2026-11-03T12:00:00.000Z";
const hookId = `hook_${"a".repeat(32)}`;
const digest = `sha256:${"c".repeat(64)}`;
const spec = {
  allowPrivate: false,
  events: ["session.idle"],
  filters: [],
  secretEnv: "MAIA_WEBHOOK_SECRET_HOOK",
  url: "https://receiver.example/hook",
} as const;
const hook = {
  actorId: "actor_local_user",
  createdAt: at,
  droppedParked: 0,
  gapResets: 0,
  id: hookId,
  revision: "1",
  schemaVersion: "maia.webhook/v1",
  spec,
  state: "active",
  updatedAt: at,
} as const;
const change = { kind: "add", spec } as const;
const previewInput = { change, commandId: "command_01" } as const;
const confirmation = { inputDigest: digest, proof: "q".repeat(43) } as const;
const previewResult = {
  ...previewInput,
  ...confirmation,
  actorId: "actor_local_user",
  expiresAt: "2026-11-03T12:00:30.000Z",
  issuedAt: at,
  method: "webhooks.change.preview",
  webhookId: hookId,
} as const;
const confirmInput = { ...previewInput, ...confirmation } as const;
const confirmResult = {
  actorId: "actor_local_user",
  commandId: "command_01",
  delivery: "new",
  inputDigest: digest,
  kind: "add",
  method: "webhooks.change.confirm",
  receipt: {
    actorId: "actor_local_user",
    aggregateRevision: "1",
    commandId: "command_01",
    createdAt: at,
    eventCursor: "3",
    method: "webhooks.change.confirm",
    receiptId: "receipt_01",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: hookId, type: "webhook" },
    updatedAt: at,
  },
  webhook: hook,
} as const;
const listResult = { items: [hook], method: "webhooks.list" } as const;
const deliveriesResult = {
  items: [],
  method: "webhooks.deliveries",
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

void test("Webhooks SDK maps list, deliveries, preview and confirm losslessly", async () => {
  const seen: unknown[] = [];
  assert.deepEqual(
    await clientFor(listResult, seen).listWebhooks({ limit: 10 }, options),
    listResult,
  );
  assert.deepEqual(
    await clientFor(deliveriesResult, seen).listWebhookDeliveries(
      { failedOnly: true, limit: 10 },
      options,
    ),
    deliveriesResult,
  );
  assert.deepEqual(
    await clientFor(previewResult, seen).previewWebhookChange(
      previewInput,
      options,
    ),
    previewResult,
  );
  assert.deepEqual(
    await clientFor(confirmResult, seen).confirmWebhookChange(
      confirmInput,
      options,
    ),
    confirmResult,
  );
  assert.equal(seen.length, 4);
});

void test("a mismatched confirm is an unknown outcome and a mismatched preview is invalid", async () => {
  await assert.rejects(
    clientFor({
      ...confirmResult,
      commandId: "command_02",
    }).confirmWebhookChange(confirmInput, options),
    (error) =>
      error instanceof MaiaClientError && error.code === "outcome_unknown",
  );
  await assert.rejects(
    clientFor({
      ...previewResult,
      commandId: "command_02",
    }).previewWebhookChange(previewInput, options),
    (error) =>
      error instanceof MaiaClientError && error.code === "invalid_response",
  );
});

void test("an add result whose spec differs from the confirmed request is an unknown outcome", async () => {
  await assert.rejects(
    clientFor({
      ...confirmResult,
      webhook: {
        ...confirmResult.webhook,
        spec: { ...spec, url: "https://other.example/hook" },
      },
    }).confirmWebhookChange(confirmInput, options),
    (error) =>
      error instanceof MaiaClientError && error.code === "outcome_unknown",
  );
});
