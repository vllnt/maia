import assert from "node:assert/strict";
import test from "node:test";

import { MaiaClientError } from "@maiaos/sdk";
import type {
  DiscoveredNodeApiConnection,
  NodeApiDiscoveryOptions,
} from "@maiaos/sdk/node";
import * as Effect from "effect/Effect";

import {
  invalidNodeInput,
  makeCliNodeOperations,
  newCliIdentifier,
} from "./client.js";

const fakeClient = { name: "fake-local-node-client" };
const fakeStatus = { state: "ready" };

// Local-node transport contract: exercises the discovery layer with an injected connector.
const makeRecordingConnector = () => {
  const calls: NodeApiDiscoveryOptions[] = [];
  const connector = (options: NodeApiDiscoveryOptions) =>
    Effect.runPromise(
      Effect.sync(() => {
        calls.push(options);
        return {
          client: fakeClient,
          status: fakeStatus,
        } as unknown as DiscoveredNodeApiConnection;
      }),
    );
  return { calls, connector };
};

const rejectingConnector = () => Promise.reject(new Error("connect refused"));

void test("creates prefixed opaque identifiers", () => {
  assert.match(newCliIdentifier("command"), /^command_[0-9a-f]{32}$/u);
  assert.match(newCliIdentifier("request"), /^request_[0-9a-f]{32}$/u);
  assert.notEqual(newCliIdentifier("request"), newCliIdentifier("request"));
});

void test("connects through the injected discovery options and passes request options", async () => {
  const { calls, connector } = makeRecordingConnector();
  const node = makeCliNodeOperations({
    connector,
    discoveryOptions: { profile: "profile-one" },
  });

  const result = await node.runNodeClientOperation((client, options) =>
    Effect.runPromise(
      Effect.sync(() => {
        assert.equal(client, fakeClient);
        assert.match(options.messageId ?? "", /^request_[0-9a-f]{32}$/u);
        assert.ok(options.signal instanceof AbortSignal);
        return "done";
      }),
    ),
  );

  assert.deepEqual(result, { ok: true, value: "done" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.profile, "profile-one");
  assert.ok(calls[0]?.signal instanceof AbortSignal);
  assert.equal(await node.readStatus(), fakeStatus);
});

void test("rejects invalid validated input before discovery", async () => {
  const { calls, connector } = makeRecordingConnector();
  const node = makeCliNodeOperations({ connector, discoveryOptions: {} });

  const result = await node.runValidatedNodeOperation(
    { name: 1 },
    { safeParse: () => ({ success: false }) },
    () => Effect.runPromise(Effect.succeed("unreachable")),
  );

  assert.deepEqual(result, await invalidNodeInput());
  assert.equal(calls.length, 0);
});

void test("maps connection failures to an unavailable node without recovery", async () => {
  const node = makeCliNodeOperations({
    connector: rejectingConnector,
    discoveryOptions: {},
  });

  const result = await node.runNodeClientOperation(
    () => Effect.runPromise(Effect.succeed("unreachable")),
    { commandId: "command_connect_01" },
  );

  assert.deepEqual(result, {
    error: {
      code: "node_unavailable",
      message: "Local Maia node unavailable.",
      retryable: true,
    },
    ok: false,
  });
});

void test("preserves remote protocol errors and normalizes invalid requests", async () => {
  const { connector } = makeRecordingConnector();
  const node = makeCliNodeOperations({ connector, discoveryOptions: {} });
  const remoteError = {
    code: "revision_conflict",
    message: "The revision changed.",
    retryable: false,
  };

  const remote = await node.runNodeClientOperation(() =>
    Promise.reject(
      new MaiaClientError("remote_error", "remote failure", { remoteError }),
    ),
  );
  const invalid = await node.runNodeClientOperation(() =>
    Promise.reject(new MaiaClientError("invalid_request", "invalid input")),
  );

  assert.deepEqual(remote, { error: remoteError, ok: false });
  assert.deepEqual(invalid, {
    error: {
      code: "invalid_argument",
      message: "Command input is invalid.",
      retryable: false,
    },
    ok: false,
  });
});

void test("attaches mutation recovery only to unknown client outcomes", async () => {
  const { connector } = makeRecordingConnector();
  const node = makeCliNodeOperations({ connector, discoveryOptions: {} });
  const recovery = { commandId: "command_recovery_01" };

  const unknown = await node.runNodeClientOperation(
    () => Promise.reject(new MaiaClientError("outcome_unknown", "lost reply")),
    recovery,
  );
  const saturated = await node.runNodeClientOperation(
    () => Promise.reject(new MaiaClientError("saturated", "not admitted")),
    recovery,
  );

  assert.deepEqual(unknown, {
    error: {
      code: "outcome_unknown",
      message: "Local request outcome unknown.",
      retryable: false,
    },
    ok: false,
    recovery,
  });
  assert.equal(saturated.ok, false);
  assert.equal("recovery" in saturated, false);
});
