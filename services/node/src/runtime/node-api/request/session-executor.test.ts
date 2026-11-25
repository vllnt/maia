import {
  type LocalNodeRequestEnvelope,
  type LocalNodeRequestPayload,
  SESSION_ROLE_DENIED_ERROR_CODE,
  type SessionRole,
} from "@maiaos/protocol";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { makeSessionCredentialRequestExecutor } from "./session-executor.js";

const envelope = (
  payload: LocalNodeRequestPayload,
): LocalNodeRequestEnvelope => ({
  kind: "request",
  messageId: "request_01",
  payload,
  protocolVersion: "maia.protocol/v1alpha1",
});

const requestSecret = envelope({
  method: "secret.request",
  parameters: { commandId: "command_01", name: "deploy_key" },
});
const setSecret = [
  envelope({
    method: "secret.set.preview",
    parameters: { name: "deploy_key" },
  }),
  envelope({
    method: "secret.set.confirm",
    parameters: {
      commandId: "command_02",
      expectedRevision: "0",
      expiresAt: "2026-11-24T10:05:00.000Z",
      inputDigest: `sha256:${"a".repeat(64)}`,
      name: "deploy_key",
      secretValue: "fake-value-not-real",
    },
  }),
];

const roles: readonly SessionRole[] = ["orchestrator", "worker"];

/** A Session of `role` behind the real role gate; `reached` lists what the gate let through. */
const fixture = (role: SessionRole) => {
  const reached: string[] = [];
  const execute = makeSessionCredentialRequestExecutor({
    execute: (_principal, request) => {
      reached.push(request.method);
      return Effect.succeed({ accepted: true, method: "node.shutdown" });
    },
    resolve: () => Effect.succeed({ role }),
    status: () => Effect.die("Status is not requested by this fixture."),
  });
  return {
    admitted: (request: LocalNodeRequestEnvelope) =>
      Effect.runPromise(execute(request, Buffer.alloc(32))),
    reached,
    refused: (request: LocalNodeRequestEnvelope) =>
      Effect.runPromise(Effect.flip(execute(request, Buffer.alloc(32)))),
  };
};

describe("Session credential request executor", () => {
  it.each(roles)(
    "lets a %s Session ask for a secret by name and never set one",
    async (role) => {
      const { admitted, reached, refused } = fixture(role);
      await admitted(requestSecret);
      const denied = await Promise.all(setSecret.map(refused));
      denied.forEach((error) => {
        expect(error.code).toBe(SESSION_ROLE_DENIED_ERROR_CODE);
      });
      expect(denied[0]?.message).toBe(
        `The ${role} role of this Session credential does not allow secret.set.preview.`,
      );
      expect(reached).toEqual(["secret.request"]);
    },
  );
});
