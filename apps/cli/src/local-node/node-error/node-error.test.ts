import assert from "node:assert/strict";
import test from "node:test";

import { MAIA_PROTOCOL_VERSION, MaiaClientError } from "@maiaos/sdk";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { TestClock } from "effect/testing";

import { runWithCliServices } from "../../testing/cli.js";
import { NODE_STATUS } from "../../testing/node-status.js";
import { scriptedConnection } from "../../testing/scripted-node.js";
import { makeCliNodeOperations } from "../index.js";

import {
  discoveryUnavailable,
  operationError,
  retryBriefSaturation,
} from "./index.js";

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
