import assert from "node:assert/strict";
import test from "node:test";

import { MAIA_PROTOCOL_VERSION } from "@maiaos/protocol";
import { Effect } from "effect";

import { createLocalNodeClient, MaiaClientError } from "../index.js";

const TOKEN = "t".repeat(43);
const previewInput = {
  change: { kind: "create", name: "front-desk", role: "reader" },
  commandId: "command_01",
} as const;
const previewResult = {
  ...previewInput,
  inputDigest: "c".repeat(64),
  method: "node.principal.preview",
  proof: "q".repeat(43),
  revision: "0",
  validUntil: "2026-11-24T10:00:30.000Z",
} as const;
const { method: _method, ...confirmInput } = previewResult;
const confirmResult = {
  method: "node.principal.confirm",
  name: "front-desk",
  principalId: "principal_01",
  receiptId: "receipt_01",
  replayed: false,
  revision: "1",
  role: "reader",
  state: "active",
  token: TOKEN,
} as const;
const showResult = {
  method: "node.principal.show",
  principals: [
    {
      createdAt: "2026-11-24T10:00:00.000Z",
      kind: "bot",
      name: "front-desk",
      principalId: "principal_01",
      role: "reader",
      state: "active",
    },
  ],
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
  error instanceof MaiaClientError && error.code === code;

void test("Principal SDK maps show, preview and confirm losslessly", async () => {
  const seen: unknown[] = [];
  assert.deepEqual(
    await clientFor(showResult, seen).showPrincipals(options),
    showResult,
  );
  assert.deepEqual(
    await clientFor(previewResult, seen).previewPrincipal(
      previewInput,
      options,
    ),
    previewResult,
  );
  assert.deepEqual(
    await clientFor(confirmResult, seen).confirmPrincipal(
      confirmInput,
      options,
    ),
    confirmResult,
  );
  assert.deepEqual(
    seen.map((payload) => String(Reflect.get(new Object(payload), "method"))),
    ["node.principal.show", "node.principal.preview", "node.principal.confirm"],
  );
});

void test("a revoke confirms by its exact ID and a replay carries no token", async () => {
  const revoke = {
    ...confirmInput,
    change: { kind: "revoke", principalId: "principal_01" },
    revision: "2",
  } as const;
  const revoked = {
    method: "node.principal.confirm",
    name: "front-desk",
    principalId: "principal_01",
    receiptId: "receipt_02",
    replayed: false,
    revision: "3",
    role: "reader",
    state: "revoked",
  } as const;
  assert.deepEqual(
    await clientFor(revoked).confirmPrincipal(revoke, options),
    revoked,
  );
  const { token: _token, ...replay } = confirmResult;
  assert.deepEqual(
    await clientFor({ ...replay, replayed: true }).confirmPrincipal(
      confirmInput,
      options,
    ),
    { ...replay, replayed: true },
  );
});

void test("a confirm that differs from its request is an unknown outcome", async () => {
  await Promise.all(
    [
      { role: "operator" },
      { name: "back-office" },
      { revision: "2" },
      { state: "revoked" },
    ].map((patch) =>
      assert.rejects(
        clientFor({ ...confirmResult, ...patch }).confirmPrincipal(
          confirmInput,
          options,
        ),
        failsWith("outcome_unknown"),
      ),
    ),
  );
  await assert.rejects(
    clientFor({
      ...confirmResult,
      principalId: "principal_02",
      state: "revoked",
    }).confirmPrincipal(
      {
        ...confirmInput,
        change: { kind: "revoke", principalId: "principal_01" },
      },
      options,
    ),
    failsWith("outcome_unknown"),
  );
});

void test("a preview of another change or another command is invalid", async () => {
  await Promise.all(
    [
      { change: { kind: "create", name: "front-desk", role: "operator" } },
      { change: { kind: "create", name: "back-office", role: "reader" } },
      { change: { kind: "revoke", principalId: "principal_01" } },
      { commandId: "command_09" },
    ].map((patch) =>
      assert.rejects(
        clientFor({ ...previewResult, ...patch }).previewPrincipal(
          previewInput,
          options,
        ),
        failsWith("invalid_response"),
      ),
    ),
  );
});
