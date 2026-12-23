import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

import { makeCliNodeOperations } from "./client.js";
import { discoveryReason } from "./node-error/index.js";
import {
  type CliNodeConnector,
  invalidNodeInput,
} from "./node-operation/index.js";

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
      assert.equal(yield* node.readStatus(), NODE_STATUS);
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
            "The local Maia node is unavailable: start it with 'maia node start', then retry.",
          retryable: true,
        },
        ok: false,
      });
    }),
  ));

/** A local operation whose connector fails with `error`. */
const failingWith = (error: unknown) =>
  makeCliNodeOperations({
    connector: () => Effect.fail(error),
    discoveryOptions: {},
  }).runNodeClientOperation(() => Effect.succeed("unreachable"));

void test("a real discovery in an empty runtime folder says that no Node runs and how to start one", async () => {
  const root = await mkdtemp(join(tmpdir(), "maia-cli-discovery-"));
  try {
    const result = await runWithCliServices(
      makeCliNodeOperations({
        discoveryOptions: { runtimeRootOverride: root },
      }).runNodeClientOperation(() => Effect.succeed("unreachable")),
    );

    assert.deepEqual(result, {
      error: {
        code: "node_unavailable",
        message:
          "The local Maia node is unavailable: No Maia Node is running for this profile. Start the Node: maia node start",
        retryable: true,
      },
      ok: false,
    });
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

void test("a failed local discovery keeps the SDK's reason, so node start knows that nothing is there", async () => {
  const root = await mkdtemp(join(tmpdir(), "maia-cli-discovery-"));
  try {
    const error = await runWithCliServices(
      Effect.flip(
        makeCliNodeOperations({
          discoveryOptions: { runtimeRootOverride: root },
        }).readStatus(),
      ),
    );

    assert.equal(discoveryReason(error), "transport_failed");
    assert.equal(discoveryReason(new Error("other")), undefined);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

const GENERAL_UNAVAILABLE = {
  error: {
    code: "node_unavailable",
    message:
      "The local Maia node is unavailable: start it with 'maia node start', then retry.",
    retryable: true,
  },
  ok: false,
};

void test("a real discovery failure keeps the general text for a remote Node", async () => {
  const root = await mkdtemp(join(tmpdir(), "maia-cli-discovery-"));
  try {
    const result = await runWithCliServices(
      makeCliNodeOperations({
        discoveryOptions: { runtimeRootOverride: root },
        remote: true,
      }).runNodeClientOperation(() => Effect.succeed("unreachable")),
    );

    assert.deepEqual(result, GENERAL_UNAVAILABLE);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

void test("a lookalike of a failed discovery, built outside the SDK, keeps the general text", () =>
  runWithCliServices(
    Effect.gen(function* () {
      const lookalike = new MaiaClientError(
        "transport_failure",
        "The Maia Node API could not be discovered.",
        {
          cause: {
            message: "No Maia Node is running for this profile.",
            reason: "transport_failed",
          },
        },
      );

      assert.deepEqual(yield* failingWith(lookalike), GENERAL_UNAVAILABLE);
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
        Effect.fail(
          new MaiaClientError(
            "invalid_request",
            "The Maia request failed runtime validation: Expected a role.",
          ),
        ),
      );

      assert.deepEqual(remote, { error: remoteError, ok: false });
      assert.deepEqual(invalid, {
        error: {
          code: "invalid_argument",
          message:
            "The Maia request failed runtime validation: Expected a role.",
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
