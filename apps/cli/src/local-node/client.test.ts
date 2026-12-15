import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  MAIA_PROTOCOL_VERSION,
  MaiaClientError,
  turnSendParametersSchema,
} from "@maiaos/sdk";
import type { NodeApiEffectDiscoveryOptions } from "@maiaos/sdk/node/effect";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { TestClock } from "effect/testing";

import { type CliIo, makeCli } from "../index.js";
import {
  runtimeRootHome,
  runWithCliServices,
  testEnvironment,
} from "../testing/cli.js";
import { NODE_STATUS } from "../testing/node-status.js";
import {
  answeringTransport,
  scriptedConnection,
  scriptedDependencies,
} from "../testing/scripted-node.js";
import {
  sessionCredential,
  startSessionNode,
} from "../testing/session-node.js";

import {
  type CliNodeConnector,
  discoveryReason,
  discoveryUnavailable,
  invalidNodeInput,
  makeCliNodeOperations,
  newCliIdentifier,
  operationError,
  retryBriefSaturation,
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

/**
 * Each reason of a failed SDK discovery with one of its sentences, as the
 * SDK's discovery tests pin them, and the one command the CLI names for it.
 */
const DISCOVERY_FAILURES = [
  {
    name: "no Node running",
    next: "Start the Node: maia --profile work node start",
    reason: "transport_failed",
    sentence: "No Maia Node is running for this profile.",
  },
  {
    name: "an unsafe folder",
    next: "Restart the Node: maia-node --profile work",
    reason: "discovery_invalid",
    sentence: "The Maia Node API connection directory is unsafe.",
  },
  {
    name: "an unsafe credential",
    next: "Restart the Node: maia-node --profile work",
    reason: "credential_invalid",
    sentence: "The Maia local credential is not private.",
  },
  {
    name: "a bad descriptor",
    next: "Restart the Node: maia-node --profile work",
    reason: "discovery_invalid",
    sentence: "The Maia Node API connection descriptor is invalid.",
  },
  {
    name: "an identity mismatch",
    next: "Restart the Node: maia-node --profile work",
    reason: "discovery_invalid",
    sentence: "The discovered Maia local node identity did not match.",
  },
  {
    name: "an invalid requested origin",
    next: "Check this machine: maia --profile work doctor",
    reason: "endpoint_invalid",
    sentence: "The requested Maia Node origin is invalid.",
  },
  {
    name: "a running Node that refuses the status request",
    next: "Restart the Node: maia-node --profile work",
    reason: "node_refused",
    sentence: "The Maia Node for this profile refused the status request.",
  },
  {
    name: "a profile that has no location",
    next: "Check this machine: maia --profile work doctor",
    reason: "profile_invalid",
    sentence: "The Maia local profile could not be resolved.",
  },
] as const;

/** A command a person types: `maia` or `maia-node`, in lower case. */
const COMMAND = /(?<![\w-])maia(?:-node)?(?= )/gu;

DISCOVERY_FAILURES.forEach((failure) => {
  void test(`a failed discovery names its reason and one command: ${failure.name}`, () => {
    const error = discoveryUnavailable(
      { message: failure.sentence, reason: failure.reason },
      "work",
    );

    assert.deepEqual(error, {
      code: "node_unavailable",
      message: `The local Maia node is unavailable: ${failure.sentence} ${failure.next}`,
      retryable: true,
    });
    assert.equal(error.message.match(COMMAND)?.length, 1);
  });
});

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

/** The CLI under an environment of `variables` and nothing ambient, with a connector that records operator discovery. */
const sessionCli = (variables: readonly (readonly [string, string])[]) => {
  const discoveries: NodeApiEffectDiscoveryOptions[] = [];
  const stdout: string[] = [];
  const stderr: string[] = [];
  const cli = makeCli(
    scriptedDependencies((options) =>
      Effect.sync(() => {
        discoveries.push(options);
        return scriptedConnection(answeringTransport(NODE_STATUS));
      }),
    ),
  );
  const io: CliIo = {
    stderr: (text) => {
      stderr.push(text);
    },
    stdout: (text) => {
      stdout.push(text);
    },
  };
  return {
    discoveries,
    run: (argv: readonly string[]) =>
      Effect.runPromise(
        cli(argv, "0.0.0", io).pipe(Effect.provide(testEnvironment(variables))),
      ),
    stderr,
    stdout,
  };
};

const errorCodes = (lines: readonly string[]) =>
  lines.map(
    (line) =>
      (JSON.parse(line) as { readonly error: { readonly code: string } }).error
        .code,
  );

void test("a Session launch credential reaches the Node as that Session, never as the operator", async () => {
  const node = await startSessionNode(() => ({
    error: {
      code: "role_denied",
      message:
        "The worker role of this Session credential does not allow project.show.",
      retryable: false,
    },
    ok: false,
  }));
  const credential = sessionCredential();
  try {
    const cli = sessionCli([
      ["MAIA_SESSION_CREDENTIAL", credential],
      ["MAIA_NODE_ORIGIN", node.origin],
    ]);
    assert.equal(await cli.run(["--json", "status"]), 0);
    assert.equal(
      // A full ID needs no lookup, which a Session credential could not make.
      await cli.run(["--json", "project", "show", `project_${"a".repeat(32)}`]),
      77,
    );
    assert.deepEqual(errorCodes(cli.stderr), ["role_denied"]);
    assert.deepEqual(
      node.requests.map((request) => request.method),
      ["node.status", "node.status", "node.status", "project.show"],
    );
    node.requests.forEach((request) => {
      assert.equal(request.authorization, `Maia-Session ${credential}`);
    });
    assert.deepEqual(cli.discoveries, []);
  } finally {
    await node.close();
  }
});

void test("a Session credential without a valid Node origin fails closed before any discovery", async () => {
  const node = await startSessionNode(() => ({ ok: true, result: {} }));
  try {
    const origins = [
      undefined,
      "http://localhost:4100",
      node.origin.replace("127.0.0.1", "0.0.0.0"),
    ];
    const outcomes = await Promise.all(
      origins.map(async (origin) => {
        const cli = sessionCli([
          ["MAIA_SESSION_CREDENTIAL", sessionCredential()],
          ...(origin === undefined
            ? []
            : [["MAIA_NODE_ORIGIN", origin] as const]),
        ]);
        const code = await cli.run(["--json", "project", "show", "project_01"]);
        return [code, errorCodes(cli.stderr), cli.discoveries.length];
      }),
    );
    assert.deepEqual(
      outcomes,
      origins.map(() => [70, ["configuration_invalid"], 0]),
    );
    assert.deepEqual(node.requests, []);
  } finally {
    await node.close();
  }
});

void test("a Session credential never runs an attached operation through the operator's profile", async () => {
  const node = await startSessionNode(() => ({ ok: true, result: {} }));
  try {
    const cli = sessionCli([
      ["MAIA_SESSION_CREDENTIAL", sessionCredential()],
      ["MAIA_NODE_ORIGIN", node.origin],
    ]);
    assert.equal(
      await cli.run(["--json", "context", "show", "--attached"]),
      77,
    );
    assert.deepEqual(errorCodes(cli.stderr), ["role_denied"]);
    assert.deepEqual(cli.discoveries, []);
    assert.deepEqual(node.requests, []);
  } finally {
    await node.close();
  }
});

void test("a Session credential never addresses another Node with --node", async () => {
  const node = await startSessionNode(() => ({ ok: true, result: {} }));
  try {
    const cli = sessionCli([
      ["MAIA_SESSION_CREDENTIAL", sessionCredential()],
      ["MAIA_NODE_ORIGIN", node.origin],
    ]);
    assert.equal(
      await cli.run(["--json", "--node", "vps", "project", "list"]),
      77,
    );
    assert.deepEqual(errorCodes(cli.stderr), ["role_denied"]);
    assert.deepEqual(cli.discoveries, []);
    assert.deepEqual(node.requests, []);
  } finally {
    await node.close();
  }
});

void test("without a Session credential the CLI discovers the operator's Node", async () => {
  const cli = sessionCli([]);
  assert.equal(await cli.run(["--json", "status"]), 0);
  assert.equal(cli.discoveries.length, 1);
});

void test("the test node origin joins discovery in CLI test mode only", async () => {
  const origin = "http://127.0.0.2:47001";
  const testMode = sessionCli([
    ["MAIA_TEST_MODE", "1"],
    ["MAIA_HOME", runtimeRootHome("/tmp/maia-test-root")],
    ["MAIA_CLI_TEST_NODE_ORIGIN", origin],
  ]);
  assert.equal(await testMode.run(["--json", "status"]), 0);
  assert.deepEqual(testMode.discoveries, [
    { origin, runtimeRootOverride: "/tmp/maia-test-root" },
  ]);
  const product = sessionCli([["MAIA_CLI_TEST_NODE_ORIGIN", origin]]);
  assert.equal(await product.run(["--json", "status"]), 0);
  assert.deepEqual(product.discoveries, [{}]);
});

void test("an orphaned Session origin never discovers the operator", async () => {
  const cli = sessionCli([["MAIA_NODE_ORIGIN", "http://127.0.0.1:4100"]]);
  assert.notEqual(await cli.run(["--json", "status"]), 0);
  assert.equal(cli.discoveries.length, 0);
});

const saturatedTransport = (refusals: number, requests: unknown[]) => ({
  request: (envelope: {
    readonly messageId: string;
    readonly payload: unknown;
  }) => {
    requests.push(envelope.payload);
    return requests.length <= refusals
      ? Promise.reject(new MaiaClientError("saturated", "Full."))
      : Promise.resolve({
          correlationId: envelope.messageId,
          kind: "response" as const,
          messageId: "response_01",
          payload: { ok: true as const, result: NODE_STATUS },
          protocolVersion: MAIA_PROTOCOL_VERSION,
        });
  },
});

const remoteRefusal = (saturation?: "account" | "admission" | "host") =>
  new MaiaClientError("remote_error", "Refused.", {
    remoteError: {
      code: "saturated",
      message: "Full.",
      retryable: true,
      ...(saturation === undefined ? {} : { saturation }),
      ...(saturation === "host" ? { resource: "disk" } : {}),
    },
  });

const refusingTransport = (error: MaiaClientError, requests: unknown[]) => ({
  request: (envelope: { readonly payload: unknown }) => {
    requests.push(envelope.payload);
    return Promise.reject(error);
  },
});

void test("retries only a saturated answer that admission pressure caused", () =>
  runWithCliServices(
    Effect.gen(function* () {
      const attempts = yield* Effect.forEach(
        [remoteRefusal("admission"), remoteRefusal("account"), remoteRefusal()],
        (error) =>
          Effect.gen(function* () {
            const requests: unknown[] = [];
            const fiber = yield* Effect.forkChild(
              makeCliNodeOperations({
                connector: () =>
                  Effect.succeed(
                    scriptedConnection(refusingTransport(error, requests)),
                  ),
                discoveryOptions: {},
              }).runNodeClientOperation((client, options) =>
                client.status(options),
              ),
            );
            yield* TestClock.adjust("30 seconds");
            const refused = yield* Fiber.join(fiber);
            assert.equal(refused.ok ? "" : refused.error.code, "saturated");
            return requests.length;
          }),
      );
      assert.deepEqual(attempts, [5, 1, 1]);
    }).pipe(Effect.provide(TestClock.layer())),
  ));

void test("reports a host headroom refusal at once, with the host and its resource in the error", () =>
  runWithCliServices(
    Effect.gen(function* () {
      const requests: unknown[] = [];
      const fiber = yield* Effect.forkChild(
        makeCliNodeOperations({
          connector: () =>
            Effect.succeed(
              scriptedConnection(
                refusingTransport(remoteRefusal("host"), requests),
              ),
            ),
          discoveryOptions: {},
        }).runNodeClientOperation((client, options) => client.status(options)),
      );
      yield* TestClock.adjust("30 seconds");
      const refused = yield* Fiber.join(fiber);
      assert.deepEqual(refused.ok ? undefined : refused.error, {
        code: "saturated",
        message: "Full.",
        resource: "disk",
        retryable: true,
        saturation: "host",
      });
      assert.equal(requests.length, 1);
    }).pipe(Effect.provide(TestClock.layer())),
  ));

void test("retries a saturated Node with the same request body, then reports it", () =>
  runWithCliServices(
    Effect.gen(function* () {
      const requests: unknown[] = [];
      const node = makeCliNodeOperations({
        connector: () =>
          Effect.succeed(scriptedConnection(saturatedTransport(2, requests))),
        discoveryOptions: {},
      });
      const fiber = yield* Effect.forkChild(
        node.runNodeClientOperation((client, options) =>
          client.status(options),
        ),
      );
      yield* TestClock.adjust("5 seconds");
      const answered = yield* Fiber.join(fiber);
      assert.equal(answered.ok, true);
      assert.equal(requests.length, 3);
      assert.deepEqual(
        new Set(requests.map((payload) => JSON.stringify(payload))).size,
        1,
      );

      const always: unknown[] = [];
      const exhausted = yield* Effect.forkChild(
        makeCliNodeOperations({
          connector: () =>
            Effect.succeed(scriptedConnection(saturatedTransport(99, always))),
          discoveryOptions: {},
        }).runNodeClientOperation((client, options) => client.status(options)),
      );
      yield* TestClock.adjust("30 seconds");
      const refused = yield* Fiber.join(exhausted);
      assert.equal(refused.ok, false);
      assert.equal(refused.ok ? "" : refused.error.code, "saturated");
      assert.equal(always.length, 5);
    }).pipe(Effect.provide(TestClock.layer())),
  ));

/** Refuses every attempt as saturated; `deadlineAfter` is how long the caller waits. */
const refuseUntil = (deadlineAfter?: bigint) =>
  Effect.gen(function* () {
    const start = yield* Clock.monotonicTimeNanos;
    const deadlineAt =
      deadlineAfter === undefined ? undefined : start + deadlineAfter;
    const started: bigint[] = [];
    const fiber = yield* Effect.forkChild(
      Effect.flip(
        retryBriefSaturation(
          Effect.flatMap(Clock.monotonicTimeNanos, (at) => {
            started.push(at);
            return Effect.fail(
              new MaiaClientError(
                "saturated",
                `attempt ${String(started.length)}`,
              ),
            );
          }),
          deadlineAt,
        ),
      ),
    );
    yield* TestClock.adjust("30 seconds");
    const last = yield* Fiber.join(fiber);
    return { deadlineAt, last, started };
  });

void test("retryBriefSaturation stops before its deadline and reports the last refusal", () =>
  runWithCliServices(
    Effect.gen(function* () {
      const unbounded = yield* refuseUntil();
      assert.equal(unbounded.started.length, 5);
      assert.equal(unbounded.last.message, "attempt 5");

      // Backoffs of about 0.1, 0.2, 0.4 and 0.8 s, each jittered by 20%: the
      // fourth retry cannot fit before 1.5 s less the 0.5 s margin.
      const bounded = yield* refuseUntil(1_500_000_000n);
      assert.equal(bounded.started.length, 4);
      assert.equal(bounded.last.message, "attempt 4");
      assert.ok(
        bounded.started.every(
          (at) => at < (bounded.deadlineAt ?? 0n) - 500_000_000n,
        ),
      );

      const expired = yield* refuseUntil(0n);
      assert.equal(expired.started.length, 1);
      assert.equal(expired.last.message, "attempt 1");
    }).pipe(Effect.provide(TestClock.layer())),
  ));

/** An answer the SDK built, as it marks one. */
const built = (code: string) =>
  new MaiaClientError("remote_error", "sdk text", {
    remoteError: { code, message: "sdk text", retryable: false },
    synthetic: true,
  });

void test("names a Node on another build when the SDK built a protocol_incompatible answer, and keeps the general text for other built answers", () => {
  const incompatible = operationError(built("protocol_incompatible"));
  assert.equal(incompatible.code, "protocol_incompatible");
  assert.match(incompatible.message, /run different builds of Maia/u);
  assert.match(
    operationError(built("role_denied")).message,
    /the Node sent no message of its own/u,
  );
});

void test("reports an answer the SDK refused as a non-retryable invalid_response, not an unavailable Node", () => {
  const refused = operationError(
    new MaiaClientError("invalid_response", "did not match"),
  );
  assert.deepEqual(refused, {
    code: "invalid_response",
    message: "The Node's answer did not match the request.",
    retryable: false,
  });
});
