import {
  type LocalNodeRequestEnvelope,
  type LocalNodeRequestPayload,
  SESSION_ROLE_DENIED_ERROR_CODE,
} from "@maiaos/protocol";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { makeNodeRuntimeError } from "../../errors/index.js";

import { successResponse } from "./executor.js";
import {
  makePairingCredentialRequestExecutor,
  type PairingSecretPrincipal,
} from "./pairing-executor.js";

const envelope = (
  payload: LocalNodeRequestPayload,
): LocalNodeRequestEnvelope => ({
  kind: "request",
  messageId: "request_01",
  payload,
  protocolVersion: "maia.protocol/v1alpha1",
});

const status = envelope({ method: "node.status", parameters: {} });
const read = envelope({ method: "workspace.context.show", parameters: {} });
const write = envelope({
  method: "turn.cancel",
  parameters: {
    commandId: "command_01",
    expectedRevision: "1",
    turnId: "turn_01",
  },
});
const shutdown = envelope({ method: "node.shutdown", parameters: {} });
const redeem = envelope({
  method: "node.pairing.redeem",
  parameters: { clientId: "laptop", commandId: "command_02" },
});
const accessSetup = [
  envelope({ method: "node.pairing.show", parameters: {} }),
  envelope({ method: "node.reach.show", parameters: {} }),
];
const secretSetting = [
  envelope({
    method: "secret.set.preview",
    parameters: { name: "deploy_key" },
  }),
  envelope({
    method: "secret.set.confirm",
    parameters: {
      commandId: "command_03",
      expectedRevision: "0",
      expiresAt: "2026-11-24T10:05:00.000Z",
      inputDigest: `sha256:${"a".repeat(64)}`,
      name: "deploy_key",
      secretValue: "fake-value-not-real",
    },
  }),
];

const reader: PairingSecretPrincipal = {
  clientId: "laptop",
  kind: "credential",
  pairingId: "pairing_01",
  role: "reader",
};
const operator: PairingSecretPrincipal = { ...reader, role: "operator" };
const code: PairingSecretPrincipal = { kind: "code", pairingId: "pairing_01" };

// Any valid result stands in for what the operator's own executor answers.
const delegated = {
  response: successResponse(
    { accepted: true, method: "node.shutdown" },
    "request_01",
  ),
  stop: false,
};

/** Counts what reaches each seam, so a refusal shows nothing ran. */
const fixture = (principal: "refuse" | PairingSecretPrincipal) => {
  const calls = { delegate: [] as string[], redeem: [] as string[] };
  const execute = makePairingCredentialRequestExecutor({
    delegate: (request) => {
      calls.delegate.push(request.payload.method);
      return Effect.succeed(delegated);
    },
    redeem: (input) => {
      calls.redeem.push(`${input.pairingId}:${input.clientId}`);
      return Effect.succeed({
        clientId: input.clientId,
        credential: "c".repeat(43),
        expiresAt: "2027-02-17T10:00:00.000Z",
        pairingId: input.pairingId,
        receiptId: "receipt_01",
        replayed: false,
        role: "reader",
      });
    },
    resolve: () =>
      principal === "refuse"
        ? Effect.fail(
            makeNodeRuntimeError(
              "authentication_failed",
              "The pairing credential was revoked.",
            ),
          )
        : Effect.succeed(principal),
  });
  const run = (request: LocalNodeRequestEnvelope) =>
    Effect.runPromise(execute(request, "s".repeat(43)));
  const refused = (request: LocalNodeRequestEnvelope) =>
    Effect.runPromise(Effect.flip(execute(request, "s".repeat(43))));
  return { calls, refused, run };
};

describe("pairing credential request executor", () => {
  it("redeems the pairing a code names and runs nothing else", async () => {
    const { calls, run } = fixture(code);
    const outcome = await run(redeem);
    expect(calls).toEqual({ delegate: [], redeem: ["pairing_01:laptop"] });
    expect(outcome.response.payload).toMatchObject({
      ok: true,
      result: { credential: "c".repeat(43), method: "node.pairing.redeem" },
    });
  });

  it("refuses a code for every other operation before any handler", async () => {
    const { calls, refused } = fixture(code);
    const errors = await Promise.all([status, read, write].map(refused));
    errors.forEach((error) => {
      expect(error.code).toBe(SESSION_ROLE_DENIED_ERROR_CODE);
    });
    expect(calls).toEqual({ delegate: [], redeem: [] });
  });

  it("lets a reader run reads and refuses its writes", async () => {
    const { calls, refused, run } = fixture(reader);
    await run(status);
    await run(read);
    const denied = await refused(write);
    expect(denied.code).toBe(SESSION_ROLE_DENIED_ERROR_CODE);
    expect(denied.message).toBe(
      "The reader role of this pairing credential does not allow turn.cancel.",
    );
    expect(calls.delegate).toEqual(["node.status", "workspace.context.show"]);
  });

  it("lets an operator run registered operations, never access setup, a secret set or an unregistered one", async () => {
    const { calls, refused, run } = fixture(operator);
    await run(read);
    await run(write);
    const errors = await Promise.all(
      [...accessSetup, ...secretSetting, shutdown, redeem].map(refused),
    );
    errors.forEach((error) => {
      expect(error.code).toBe(SESSION_ROLE_DENIED_ERROR_CODE);
    });
    expect(calls.delegate).toEqual(["workspace.context.show", "turn.cancel"]);
    expect(calls.redeem).toEqual([]);
  });

  it("refuses a secret that does not resolve before any handler, naming why", async () => {
    const { calls, refused } = fixture("refuse");
    const errors = await Promise.all(
      [status, read, write, redeem].map(refused),
    );
    errors.forEach((error) => {
      expect(error.code).toBe("authentication_failed");
      expect(error.message).toBe("The pairing credential was revoked.");
    });
    expect(calls).toEqual({ delegate: [], redeem: [] });
  });
});
