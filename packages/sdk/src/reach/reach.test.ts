import assert from "node:assert/strict";
import test from "node:test";

import { MAIA_PROTOCOL_VERSION } from "@maiaos/protocol";
import { Effect } from "effect";

import { createLocalNodeClient, MaiaClientError } from "../index.js";

const bind = { address: "100.64.0.7", port: 7788 } as const;
const previewInput = { change: { bind }, commandId: "command_01" } as const;
const previewResult = {
  ...previewInput,
  inputDigest: "c".repeat(64),
  method: "node.reach.preview",
  proof: "q".repeat(43),
  revision: "0",
  transport: "cleartext-http",
  validUntil: "2026-11-19T10:00:30.000Z",
} as const;
const {
  method: _method,
  transport: _transport,
  ...confirmInput
} = previewResult;
const confirmResult = {
  applied: { state: "listening" },
  bind,
  method: "node.reach.confirm",
  receiptId: "receipt_01",
  replayed: false,
  revision: "1",
} as const;
const showResult = {
  bind,
  method: "node.reach.show",
  revision: "1",
  state: "listening",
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

void test("Reach SDK maps show, preview and confirm losslessly", async () => {
  const seen: unknown[] = [];
  assert.deepEqual(
    await clientFor(showResult, seen).showReach(options),
    showResult,
  );
  assert.deepEqual(
    await clientFor(previewResult, seen).previewReach(previewInput, options),
    previewResult,
  );
  assert.deepEqual(
    await clientFor(confirmResult, seen).confirmReach(confirmInput, options),
    confirmResult,
  );
  assert.deepEqual(
    seen.map((payload) => String(Reflect.get(new Object(payload), "method"))),
    ["node.reach.show", "node.reach.preview", "node.reach.confirm"],
  );
});

const failsWith = (code: string) => (error: unknown) =>
  error instanceof MaiaClientError && error.code === code;

void test("a preview of a bind that does not name its cleartext transport is invalid", async () => {
  const { transport: _omitted, ...unnamed } = previewResult;
  await assert.rejects(
    clientFor(unnamed).previewReach(previewInput, options),
    failsWith("invalid_response"),
  );
  const off = { change: {}, commandId: "command_off" } as const;
  const { change: _change, transport: _none, ...rest } = previewResult;
  assert.deepEqual(
    await clientFor({ ...rest, ...off }).previewReach(off, options),
    { ...rest, ...off },
  );
});

void test("a confirm that differs from its request is an unknown outcome and a differing preview is invalid", async () => {
  await Promise.all(
    [{ bind: { address: "100.64.0.8", port: 7788 } }, { revision: "2" }].map(
      (patch) =>
        assert.rejects(
          clientFor({ ...confirmResult, ...patch }).confirmReach(
            confirmInput,
            options,
          ),
          failsWith("outcome_unknown"),
        ),
    ),
  );
  await assert.rejects(
    clientFor({ ...previewResult, commandId: "command_02" }).previewReach(
      previewInput,
      options,
    ),
    failsWith("invalid_response"),
  );
});
