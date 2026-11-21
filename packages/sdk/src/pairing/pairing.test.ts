import assert from "node:assert/strict";
import test from "node:test";

import { MAIA_PROTOCOL_VERSION } from "@maiaos/protocol";
import { Effect } from "effect";

import { createLocalNodeClient, MaiaClientError } from "../index.js";

const CODE = "c".repeat(43);
const CREDENTIAL = "k".repeat(43);
const previewInput = {
  change: { kind: "create", role: "reader" },
  commandId: "command_01",
} as const;
const previewResult = {
  ...previewInput,
  inputDigest: "c".repeat(64),
  method: "node.pairing.preview",
  proof: "q".repeat(43),
  revision: "0",
  validUntil: "2026-11-19T10:00:30.000Z",
} as const;
const { method: _method, ...confirmInput } = previewResult;
const confirmResult = {
  code: CODE,
  expiresAt: "2026-11-19T10:10:00.000Z",
  method: "node.pairing.confirm",
  pairingId: "pairing_01",
  receiptId: "receipt_01",
  replayed: false,
  revision: "1",
  role: "reader",
  state: "pending",
} as const;
const redeemInput = { clientId: "laptop", commandId: "command_02" } as const;
const redeemResult = {
  clientId: "laptop",
  credential: CREDENTIAL,
  expiresAt: "2027-02-17T10:00:00.000Z",
  method: "node.pairing.redeem",
  pairingId: "pairing_01",
  receiptId: "receipt_02",
  replayed: false,
  role: "reader",
} as const;
const showResult = {
  method: "node.pairing.show",
  pairings: [
    {
      createdAt: "2026-11-19T10:00:00.000Z",
      expiresAt: "2026-11-19T10:10:00.000Z",
      pairingId: "pairing_01",
      role: "reader",
      state: "pending",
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

void test("Pairing SDK maps show, preview, confirm and redeem losslessly", async () => {
  const seen: unknown[] = [];
  assert.deepEqual(
    await clientFor(showResult, seen).showPairings(options),
    showResult,
  );
  assert.deepEqual(
    await clientFor(previewResult, seen).previewPairing(previewInput, options),
    previewResult,
  );
  assert.deepEqual(
    await clientFor(confirmResult, seen).confirmPairing(confirmInput, options),
    confirmResult,
  );
  assert.deepEqual(
    await clientFor(redeemResult, seen).redeemPairing(redeemInput, options),
    redeemResult,
  );
  assert.deepEqual(
    seen.map((payload) => String(Reflect.get(new Object(payload), "method"))),
    [
      "node.pairing.show",
      "node.pairing.preview",
      "node.pairing.confirm",
      "node.pairing.redeem",
    ],
  );
});

void test("a revoke confirms by its exact ID and a replay carries no code or credential", async () => {
  const revoke = {
    ...confirmInput,
    change: { kind: "revoke", pairingId: "pairing_01" },
    revision: "2",
  } as const;
  const revoked = {
    method: "node.pairing.confirm",
    pairingId: "pairing_01",
    receiptId: "receipt_03",
    replayed: true,
    revision: "3",
    role: "reader",
    state: "revoked",
  } as const;
  assert.deepEqual(
    await clientFor(revoked).confirmPairing(revoke, options),
    revoked,
  );
  const { code: _code, ...replay } = confirmResult;
  assert.deepEqual(
    await clientFor({ ...replay, replayed: true }).confirmPairing(
      confirmInput,
      options,
    ),
    { ...replay, replayed: true },
  );
  const { credential: _credential, ...redeemReplay } = redeemResult;
  assert.deepEqual(
    await clientFor({ ...redeemReplay, replayed: true }).redeemPairing(
      redeemInput,
      options,
    ),
    { ...redeemReplay, replayed: true },
  );
});

void test("a confirm or a redeem that differs from its request is an unknown outcome", async () => {
  await Promise.all(
    [{ role: "operator" }, { revision: "2" }, { state: "revoked" }].map(
      (patch) =>
        assert.rejects(
          clientFor({ ...confirmResult, ...patch }).confirmPairing(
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
      pairingId: "pairing_02",
      state: "revoked",
    }).confirmPairing(
      {
        ...confirmInput,
        change: { kind: "revoke", pairingId: "pairing_01" },
      },
      options,
    ),
    failsWith("outcome_unknown"),
  );
  await assert.rejects(
    clientFor({ ...redeemResult, clientId: "phone" }).redeemPairing(
      redeemInput,
      options,
    ),
    failsWith("outcome_unknown"),
  );
});

void test("a preview of another change or another command is invalid", async () => {
  await Promise.all(
    [
      { change: { kind: "create", role: "operator" } },
      { change: { kind: "revoke", pairingId: "pairing_01" } },
      { commandId: "command_09" },
    ].map((patch) =>
      assert.rejects(
        clientFor({ ...previewResult, ...patch }).previewPairing(
          previewInput,
          options,
        ),
        failsWith("invalid_response"),
      ),
    ),
  );
});
