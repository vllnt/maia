import assert from "node:assert/strict";
import test from "node:test";

import { MaiaClientError, turnSendParametersSchema } from "@maiaos/sdk";
import type { NodeApiEffectDiscoveryOptions } from "@maiaos/sdk/node/effect";
import * as Effect from "effect/Effect";

import { runWithCliServices } from "../testing/cli.js";
import { NODE_STATUS } from "../testing/node-status.js";
import {
  answeringTransport,
  scriptedConnection,
} from "../testing/scripted-node.js";

import {
  type CliNodeConnector,
  invalidNodeInput,
  makeCliNodeOperations,
  newCliIdentifier,
} from "./client.js";

// Local-node transport contract: exercises the discovery layer with an injected connector.
const makeRecordingConnector = () => {
  const calls: NodeApiEffectDiscoveryOptions[] = [];
  const connection = scriptedConnection(answeringTransport("unused"));
  const connector: CliNodeConnector = (options) =>
    Effect.sync(() => {
      calls.push(options);
      return connection;
    });
  return { calls, connection, connector };
};

const rejectingConnector: CliNodeConnector = () =>
  Effect.fail(new Error("connect refused"));

void test("creates prefixed opaque identifiers", () =>
  runWithCliServices(
    Effect.gen(function* () {
      assert.match(
        yield* newCliIdentifier("command"),
        /^command_[0-9a-f]{32}$/u,
      );
      assert.match(
        yield* newCliIdentifier("request"),
        /^request_[0-9a-f]{32}$/u,
      );
      assert.notEqual(
        yield* newCliIdentifier("request"),
        yield* newCliIdentifier("request"),
      );
    }),
  ));

void test("connects through the injected discovery options and passes request options", () =>
  runWithCliServices(
    Effect.gen(function* () {
      const { calls, connection, connector } = makeRecordingConnector();
      const node = makeCliNodeOperations({
        connector,
        discoveryOptions: { profile: "profile-one" },
      });

      const result = yield* node.runNodeClientOperation((client, options) =>
        Effect.sync(() => {
          assert.equal(client, connection.client);
          assert.match(options.messageId ?? "", /^request_[0-9a-f]{32}$/u);
          assert.equal(options.signal, undefined);
          return "done";
        }),
      );

      assert.deepEqual(result, { ok: true, value: "done" });
      assert.deepEqual(calls, [{ profile: "profile-one" }]);
      assert.equal(yield* node.readStatus, NODE_STATUS);
    }),
  ));

void test("rejects invalid validated input before discovery", () =>
  runWithCliServices(
    Effect.gen(function* () {
      const { calls, connector } = makeRecordingConnector();
      const node = makeCliNodeOperations({ connector, discoveryOptions: {} });

      const result = yield* node.runValidatedNodeOperation(
        { name: 1 },
        { safeParse: () => ({ success: false }) },
        () => Effect.succeed("unreachable"),
      );

      assert.deepEqual(result, yield* invalidNodeInput());
      assert.equal(calls.length, 0);
    }),
  ));

void test("names the invalid field, never its value, so a coordinator can fix its call", () =>
  runWithCliServices(
    Effect.gen(function* () {
      const node = makeCliNodeOperations({
        connector: rejectingConnector,
        discoveryOptions: {},
      });
      const run = (input: unknown) =>
        node.runValidatedNodeOperation(input, turnSendParametersSchema, () =>
          Effect.succeed("unreachable"),
        );

      const missing = yield* run({ afterCursor: "0" });
      const wrong = yield* run({
        commandId: "command_send_01",
        expectedRevision: "1",
        input: "secret prompt",
        sessionId: "session_01",
      });

      assert.deepEqual(missing, {
        error: {
          code: "invalid_argument",
          message:
            'The command input is invalid: Expected no excess property at ["afterCursor"] Missing key at ["commandId"] Missing key at ["expectedRevision"] Missing key at ["input"] Missing key at ["sessionId"].',
          retryable: false,
        },
        ok: false,
      });
      assert.ok(!wrong.ok);
      assert.equal(
        wrong.error.message,
        'The command input is invalid: Expected object at ["input"].',
      );
    }),
  ));

void test("maps connection failures to an unavailable node without recovery", () =>
  runWithCliServices(
    Effect.gen(function* () {
      const node = makeCliNodeOperations({
        connector: rejectingConnector,
        discoveryOptions: {},
      });

      const result = yield* node.runNodeClientOperation(
        () => Effect.succeed("unreachable"),
        { commandId: "command_connect_01" },
      );

      assert.deepEqual(result, {
        error: {
          code: "node_unavailable",
          message:
            "The local Maia node is unavailable: start it with 'maia-node --desktop', or 'pnpm dev:node' in a dev worktree, then retry.",
          retryable: true,
        },
        ok: false,
      });
    }),
  ));

void test("preserves remote protocol errors and normalizes invalid requests", () =>
  runWithCliServices(
    Effect.gen(function* () {
      const { connector } = makeRecordingConnector();
      const node = makeCliNodeOperations({ connector, discoveryOptions: {} });
      const remoteError = {
        code: "revision_conflict",
        message: "The revision changed.",
        retryable: false,
      };

      const remote = yield* node.runNodeClientOperation(() =>
        Effect.fail(
          new MaiaClientError("remote_error", "remote failure", {
            remoteError,
          }),
        ),
      );
      const invalid = yield* node.runNodeClientOperation(() =>
        Effect.fail(new MaiaClientError("invalid_request", "invalid input")),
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
    }),
  ));

void test("attaches mutation recovery only to unknown client outcomes", () =>
  runWithCliServices(
    Effect.gen(function* () {
      const { connector } = makeRecordingConnector();
      const node = makeCliNodeOperations({ connector, discoveryOptions: {} });
      const recovery = { commandId: "command_recovery_01" };

      const unknown = yield* node.runNodeClientOperation(
        () => Effect.fail(new MaiaClientError("outcome_unknown", "lost reply")),
        recovery,
      );
      const saturated = yield* node.runNodeClientOperation(
        () => Effect.fail(new MaiaClientError("saturated", "not admitted")),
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
    }),
  ));
