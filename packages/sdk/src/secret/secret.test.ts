import assert from "node:assert/strict";
import test from "node:test";

import { MAIA_PROTOCOL_VERSION } from "@maiaos/protocol";
import { Effect } from "effect";

import { createLocalNodeClient, MaiaClientError } from "../index.js";

const fakeValue = "not-a-real-value-0000";
const at = "2026-10-03T12:00:00.000Z";
const inputDigest = `sha256:${"b".repeat(64)}`;
const itemId = `inbox_${"a".repeat(32)}`;
const receiptOf = (
  method: string,
  target: { readonly id: string; readonly type: string },
  aggregateRevision: string,
) =>
  ({
    actorId: "actor_local_user",
    aggregateRevision,
    commandId: "command_01",
    createdAt: at,
    eventCursor: "4",
    method,
    receiptId: "receipt_01",
    schemaVersion: 1,
    state: "succeeded",
    target,
    updatedAt: at,
  }) as const;
const requested = {
  commandId: "command_01",
  delivery: "new",
  itemId,
  method: "secret.request",
  name: "deploy_key",
  receipt: receiptOf("secret.request", { id: itemId, type: "inbox_item" }, "1"),
} as const;
const previewed = {
  actorId: "actor_local_user",
  expectedRevision: "0",
  expiresAt: "2026-10-03T12:05:00.000Z",
  inputDigest,
  issuedAt: at,
  method: "secret.set.preview",
  name: "deploy_key",
} as const;
const confirmInput = {
  commandId: "command_01",
  expectedRevision: "0",
  expiresAt: previewed.expiresAt,
  inputDigest,
  name: "deploy_key",
  secretValue: fakeValue,
} as const;
const confirmed = {
  commandId: "command_01",
  delivery: "new",
  inputDigest,
  method: "secret.set.confirm",
  name: "deploy_key",
  receipt: receiptOf(
    "secret.set.confirm",
    { id: "deploy_key", type: "secret" },
    "1",
  ),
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

const failsWith = (code: string) => (error: unknown) =>
  error instanceof MaiaClientError &&
  error.code === code &&
  !error.message.includes(fakeValue);

void test("Secret SDK maps request, preview and confirm losslessly", async () => {
  const seen: unknown[] = [];
  assert.deepEqual(
    await clientFor(requested, seen).requestSecret(
      { commandId: "command_01", name: "deploy_key" },
      options,
    ),
    requested,
  );
  assert.deepEqual(
    await clientFor(previewed, seen).previewSecretSet(
      { name: "deploy_key" },
      options,
    ),
    previewed,
  );
  assert.deepEqual(
    await clientFor(confirmed, seen).confirmSecretSet(confirmInput, options),
    confirmed,
  );
  assert.deepEqual(
    seen.map((payload) => String(Reflect.get(new Object(payload), "method"))),
    ["secret.request", "secret.set.preview", "secret.set.confirm"],
  );
});

void test("a response for another name, command or digest is refused without the value", async () => {
  await assert.rejects(
    clientFor({ ...requested, name: "other_key" }).requestSecret(
      { commandId: "command_01", name: "deploy_key" },
      options,
    ),
    failsWith("outcome_unknown"),
  );
  await assert.rejects(
    clientFor({ ...previewed, name: "other_key" }).previewSecretSet(
      { name: "deploy_key" },
      options,
    ),
    failsWith("invalid_response"),
  );
  await Promise.all(
    [
      { name: "other_key" },
      { commandId: "command_other" },
      { inputDigest: `sha256:${"c".repeat(64)}` },
    ].map((patch) =>
      assert.rejects(
        clientFor({ ...confirmed, ...patch }).confirmSecretSet(
          confirmInput,
          options,
        ),
        failsWith("outcome_unknown"),
      ),
    ),
  );
});

void test("a value the protocol refuses never leaves the client", async () => {
  const seen: unknown[] = [];
  await assert.rejects(
    clientFor(confirmed, seen).confirmSecretSet(
      { ...confirmInput, secretValue: "tab\there" },
      options,
    ),
  );
  assert.deepEqual(seen, []);
});
