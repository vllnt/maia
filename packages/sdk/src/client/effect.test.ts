import assert from "node:assert/strict";
import test from "node:test";

import {
  MAIA_PROTOCOL_VERSION,
  type ProtocolRequestEnvelope,
} from "@maiaos/protocol";
import * as Effect from "effect/Effect";

import { MaiaClientError, type MaiaTransport } from "../index.js";

import { createLocalNodeEffectClient } from "./effect.js";

const response = (
  envelope: ProtocolRequestEnvelope<unknown>,
  payload: unknown,
) => ({
  correlationId: envelope.messageId,
  kind: "response",
  messageId: "response_effect_client",
  payload,
  protocolVersion: MAIA_PROTOCOL_VERSION,
});

const scripted = (
  payload: unknown,
): { readonly methods: string[]; readonly transport: MaiaTransport } => {
  const methods: string[] = [];
  return {
    methods,
    transport: {
      request: (envelope) => {
        const request = envelope.payload as { readonly method: string };
        methods.push(request.method);
        return Promise.resolve(response(envelope, payload));
      },
    },
  };
};

void test("runs an operation as an Effect value over a caller's transport", async () => {
  const { methods, transport } = scripted({
    ok: true,
    result: { items: [], method: "project.list" },
  });
  const client = createLocalNodeEffectClient(transport);
  const operation = client.listProjects(
    { afterCursor: "0", limit: 20 },
    { messageId: "request_effect_list" },
  );
  assert.deepEqual(methods, []);
  assert.deepEqual(await Effect.runPromise(operation), {
    items: [],
    method: "project.list",
  });
  assert.deepEqual(methods, ["project.list"]);
});

void test("fails typed with the Node's protocol error", async () => {
  const remote = {
    code: "resource_not_found",
    message: "The project was not found.",
    retryable: false,
  };
  const { transport } = scripted({ error: remote, ok: false });
  const error = await Effect.runPromise(
    Effect.flip(
      createLocalNodeEffectClient(transport).showProject(
        { projectId: "project_missing" },
        { messageId: "request_effect_show" },
      ),
    ),
  );
  assert.ok(error instanceof MaiaClientError);
  assert.equal(error.code, "remote_error");
  assert.deepEqual(error.remoteError, remote);
});

void test("reports an unverifiable mutation acknowledgement as an unknown outcome", async () => {
  const { transport } = scripted({ ok: true, result: { unexpected: true } });
  const error = await Effect.runPromise(
    Effect.flip(
      createLocalNodeEffectClient(transport).acquirePortLease(
        { commandId: "command_effect_lease", purpose: "dev-server" },
        { messageId: "request_effect_lease" },
      ),
    ),
  );
  assert.ok(error instanceof MaiaClientError);
  assert.equal(error.code, "outcome_unknown");
});
