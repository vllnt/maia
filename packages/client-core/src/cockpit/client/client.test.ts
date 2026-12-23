import assert from "node:assert/strict";
import test from "node:test";

import type * as Sdk from "@maiaos/sdk";
import { MaiaClientError, type NodeChange } from "@maiaos/sdk";
import {
  Clock,
  Deferred,
  Effect,
  Fiber,
  Layer,
  Queue,
  Semaphore,
  Stream,
} from "effect";
import { TestClock } from "effect/testing";

import {
  makeNodeRegistry,
  NODE_CONNECTING,
} from "../../node-registry/index.js";
import { NodeChanges } from "../../presentation/index.js";
import { makeFakeNode } from "../../testing/fake-node.js";
import {
  scriptedClient,
  ScriptedRefusal,
} from "../../testing/scripted-client.js";
import { makeCockpit } from "../controller/index.js";

import {
  mutate,
  read,
  ReadAdmission,
  type ReadAdmissionService,
  REQUEST_DEADLINE_MILLISECONDS,
  toCockpitError,
} from "./client.js";

const refused = (code: string) =>
  new MaiaClientError("remote_error", "Refused.", {
    remoteError: { code, message: "Free a slot first.", retryable: false },
  });

const native = (reason: string) =>
  new MaiaClientError("cancelled", "Stopped.", { cause: { reason } });

void test("a Node refusal keeps its code and explanation", () => {
  const error = toCockpitError("session.create", refused("saturated"));
  assert.equal(error.reason, "refused");
  assert.equal(error.code, "saturated");
  assert.equal(error.detail, "Free a slot first.");
  assert.equal(
    toCockpitError("session.show", refused("resource_not_found")).reason,
    "refused",
  );
  assert.equal(
    toCockpitError("session.list", refused("authorization_failed")).reason,
    "denied",
  );
});

void test("a mutation the Node never answered may have committed", () => {
  const lost = new MaiaClientError("transport_failure", "Lost.");
  assert.equal(toCockpitError("session.list", lost).reason, "offline");
  assert.equal(
    toCockpitError("session.stop", lost, true).reason,
    "outcome_unknown",
  );
});

void test("the native confirmation reasons stay the cockpit's own", () => {
  assert.equal(
    toCockpitError("session.stop", native("confirmation_declined")).reason,
    "declined",
  );
  const busy = toCockpitError(
    "session.stop",
    native("confirmation_unavailable"),
  );
  assert.equal(busy.reason, "sheet_busy");
  const gate = toCockpitError("approval.respond", native("request_denied"));
  assert.equal(gate.reason, "denied");
  // The Desktop bridge refused it; the Node never saw it.
  assert.equal(
    gate.message,
    "The Desktop bridge refused this request; nothing was applied.",
  );
  assert.equal(
    toCockpitError("session.list", refused("authorization_failed")).message,
    "The Node denied this request.",
  );
  assert.equal(
    toCockpitError("session.list", new Error("x")).reason,
    "offline",
  );
});

const bridge = (reason: string, detail?: unknown) =>
  new MaiaClientError("transport_failure", "The Desktop request failed.", {
    cause: { reason, ...(detail === undefined ? {} : { detail }) },
  });

void test("a remote bridge that is opening or unreachable keeps its reason, bounded", () => {
  const connecting = toCockpitError("session.list", bridge(NODE_CONNECTING));
  assert.equal(connecting.reason, "offline");
  assert.equal(connecting.code, NODE_CONNECTING);
  assert.equal(connecting.detail, undefined);

  const refused =
    "ssh: connect to host vps.example port 22: Connection refused";
  const unreachable = toCockpitError(
    "session.list",
    bridge("node_unreachable", refused),
  );
  assert.deepEqual(
    [unreachable.reason, unreachable.code, unreachable.detail],
    ["offline", "node_unreachable", refused],
  );
  assert.equal(
    toCockpitError("session.list", bridge("node_unreachable", "x".repeat(900)))
      .detail?.length,
    240,
  );
  assert.equal(
    toCockpitError("session.list", bridge("node_unreachable", { text: "no" }))
      .detail,
    undefined,
  );
  assert.equal(
    toCockpitError("session.list", bridge("transport_failed", refused)).detail,
    undefined,
  );
});

/**
 * A second instance of the SDK's error module, as a bundled CLI holds it. The
 * leaf module is deliberate: a query on the package entry would load a new
 * entry that reuses the cached leaf, so its class would be the same one.
 */
const secondCopy = (await import(
  new URL(
    "request/client-error/client-error.js?second-copy",
    import.meta.resolve("@maiaos/sdk"),
  ).href
)) as Pick<typeof Sdk, "MaiaClientError">;

void test("an error from another copy of the SDK keeps its reason", () => {
  assert.notEqual(secondCopy.MaiaClientError, MaiaClientError);
  const unreachable = toCockpitError(
    "session.list",
    new secondCopy.MaiaClientError("transport_failure", "The request failed.", {
      cause: { detail: "ssh: timed out", reason: "node_unreachable" },
    }),
  );
  assert.deepEqual(
    [unreachable.reason, unreachable.code, unreachable.detail],
    ["offline", "node_unreachable", "ssh: timed out"],
  );
  const refusal = new secondCopy.MaiaClientError("remote_error", "Refused.", {
    remoteError: {
      code: "authorization_failed",
      message: "No.",
      retryable: false,
    },
  });
  assert.equal(toCockpitError("session.stop", refusal, true).reason, "denied");
});

const deadlineNanos = BigInt(REQUEST_DEADLINE_MILLISECONDS) * 1_000_000n;

/** Lets forked fibers and resolved SDK promises run under the TestClock. */
const settle = Effect.forEach(
  Array.from({ length: 20 }),
  () =>
    Effect.promise(
      () =>
        new Promise<void>((resolve) => {
          setImmediate(resolve);
        }),
    ).pipe(Effect.andThen(Effect.yieldNow)),
  { discard: true },
);

/** Runs an effect on the test Clock with a wall clock a test moves, apart from monotonic time and sleeps. */
const withSkewedWallClock =
  (skew: { millis: number }) =>
  <TValue, TError>(effect: Effect.Effect<TValue, TError>) =>
    Effect.flatMap(Effect.service(Clock.Clock), (base) => {
      const wallMillis = () => base.currentTimeMillisUnsafe() + skew.millis;
      const wallNanos = () =>
        base.currentTimeNanosUnsafe() + BigInt(skew.millis) * 1_000_000n;
      return Effect.provideService(effect, Clock.Clock, {
        currentTimeMillis: Effect.sync(wallMillis),
        currentTimeMillisUnsafe: wallMillis,
        currentTimeNanos: Effect.sync(wallNanos),
        currentTimeNanosUnsafe: wallNanos,
        monotonicTimeNanos: base.monotonicTimeNanos,
        monotonicTimeNanosUnsafe: () => base.monotonicTimeNanosUnsafe(),
        sleep: (duration) => base.sleep(duration),
      });
    });

void test("a request's deadlineAt is a monotonic instant, and the timeout fires when it is reached whatever the wall clock does", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const skew = { millis: 3_600_000 };
      const seen: { readonly deadlineAt: bigint }[] = [];
      const startedAt = yield* Clock.monotonicTimeNanos;
      const fiber = yield* Effect.forkChild(
        read(
          "session.list",
          (options) =>
            new Promise<never>(() => {
              seen.push(options);
            }),
        ).pipe(withSkewedWallClock(skew)),
      );
      yield* settle;
      const [first] = seen;
      assert.ok(first);
      // A wall clock an hour ahead would have moved a wall-time cutoff.
      assert.equal(first.deadlineAt, startedAt + deadlineNanos);

      skew.millis = -1000;
      yield* TestClock.adjust(REQUEST_DEADLINE_MILLISECONDS - 1);
      yield* settle;
      assert.equal(fiber.pollUnsafe(), undefined);
      assert.ok((yield* Clock.monotonicTimeNanos) < first.deadlineAt);

      yield* TestClock.adjust("1 millis");
      yield* settle;
      const error = yield* Effect.flip(Fiber.join(fiber));
      assert.deepEqual([error.reason, error.code], ["offline", "timed_out"]);
      assert.equal(yield* Clock.monotonicTimeNanos, first.deadlineAt);
    }).pipe(Effect.provide(TestClock.layer())),
  ));

const emptyList = { attention: [], items: [], method: "session.list" };

type Held = {
  readonly gate: Deferred.Deferred<unknown, unknown>;
  readonly method: string;
};

/** The real SDK client over a Node whose answers wait for the test, counting what it holds at once. */
const heldNode = () => {
  const held: Held[] = [];
  const flight = { now: 0, peak: 0 };
  const client = scriptedClient((request) =>
    Effect.acquireUseRelease(
      Effect.gen(function* () {
        const gate = yield* Deferred.make<unknown, unknown>();
        held.push({ gate, method: request.method });
        flight.now += 1;
        flight.peak = Math.max(flight.peak, flight.now);
        return gate;
      }),
      (gate) => Deferred.await(gate),
      () =>
        Effect.sync(() => {
          flight.now -= 1;
        }),
    ),
  );
  return { client, flight, held };
};

type HeldNode = ReturnType<typeof heldNode>;

type Admitted = { readonly at: bigint; readonly deadlineAt: bigint };

const listRead = (node: HeldNode, admitted: Admitted[] = []) =>
  Effect.flatMap(Effect.service(Clock.Clock), (clock) =>
    read("session.list", (options) => {
      admitted.push({
        at: clock.monotonicTimeNanosUnsafe(),
        deadlineAt: options.deadlineAt,
      });
      return node.client.listSessions({ afterCursor: "0", limit: 1 }, options);
    }),
  );

const limitedTo = (permits: number) =>
  Effect.map(
    Semaphore.make(permits),
    (semaphore): ReadAdmissionService =>
      (effect) =>
        semaphore.withPermits(1)(effect),
  );

void test("reads never exceed the admitted limit in flight at the SDK client", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const limit = 3;
      const node = heldNode();
      const admission = yield* limitedTo(limit);
      const fibers = yield* Effect.forEach(Array.from({ length: 8 }), () =>
        Effect.forkChild(
          listRead(node).pipe(Effect.provideService(ReadAdmission, admission)),
        ),
      );
      yield* Effect.forEach(
        fibers,
        (_fiber, index) =>
          Effect.gen(function* () {
            yield* settle;
            const held = node.held[index];
            assert.ok(held);
            yield* Deferred.succeed(held.gate, emptyList);
          }),
        { discard: true },
      );
      yield* Effect.forEach(fibers, Fiber.join, { discard: true });
      assert.ok(node.flight.peak <= limit);
    }).pipe(Effect.provide(TestClock.layer())),
  ));

const stopParameters = {
  commandId: "command_admission",
  expectedRevision: "1",
  sessionId: "session_admission",
};

void test("a mutation is sent while reads wait for a permit", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const node = heldNode();
      const admission = yield* limitedTo(1);
      const admitted = Effect.provideService(ReadAdmission, admission);
      yield* Effect.forEach(Array.from({ length: 3 }), () =>
        Effect.forkChild(listRead(node).pipe(admitted)),
      );
      yield* settle;
      const stop = yield* Effect.forkChild(
        mutate("session.stop", (options) =>
          node.client.stopSession(stopParameters, options),
        ).pipe(admitted),
      );
      yield* settle;
      const stopping = node.held.find((held) => held.method === "session.stop");
      assert.ok(stopping);
      assert.ok(
        node.held.filter((held) => held.method === "session.list").length <= 1,
      );
      yield* Deferred.fail(
        stopping.gate,
        new ScriptedRefusal({
          code: "resource_not_found",
          message: "No such Session.",
        }),
      );
      assert.equal((yield* Effect.flip(Fiber.join(stop))).reason, "refused");
    }).pipe(Effect.provide(TestClock.layer())),
  ));

void test("a read that waits longer than the deadline for a permit starts its own deadline when admitted, and succeeds", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const node = heldNode();
      const admission = yield* limitedTo(1);
      const admitted: Admitted[] = [];
      const startedAt = yield* Clock.monotonicTimeNanos;
      const fibers = yield* Effect.forEach(Array.from({ length: 3 }), () =>
        Effect.forkChild(
          listRead(node, admitted).pipe(
            Effect.provideService(ReadAdmission, admission),
          ),
        ),
      );
      const answerNext = (index: number) =>
        Effect.gen(function* () {
          yield* settle;
          const held = node.held[index];
          assert.ok(held);
          yield* Deferred.succeed(held.gate, emptyList);
        });
      // Two reads ahead hold the permit for five seconds each.
      yield* TestClock.adjust("5 seconds");
      yield* answerNext(0);
      yield* TestClock.adjust("5 seconds");
      yield* settle;
      assert.ok(node.flight.now <= 1);
      assert.ok(
        fibers.every((fiber) => {
          const exit = fiber.pollUnsafe();
          return exit === undefined || exit._tag === "Success";
        }),
      );
      yield* answerNext(1);
      yield* TestClock.adjust("1 second");
      yield* answerNext(2);
      yield* Effect.forEach(fibers, Fiber.join, { discard: true });

      const last = admitted.at(-1);
      assert.ok(last);
      assert.ok(last.at - startedAt > deadlineNanos);
      assert.ok(
        admitted.every((read) => read.deadlineAt === read.at + deadlineNanos),
      );
    }).pipe(Effect.provide(TestClock.layer())),
  ));

void test("a Node whose reads all wait for a permit is not marked unreachable", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const semaphore = yield* Semaphore.make(1);
        const admission: ReadAdmissionService = (effect) =>
          semaphore.withPermits(1)(effect);
        // Another consumer holds the Node's single permit past the deadline.
        yield* Effect.forkScoped(
          semaphore.withPermits(1)(Effect.sleep("10 seconds")),
        );
        yield* settle;
        const queue = yield* Queue.unbounded<NodeChange>();
        const registry = yield* makeNodeRegistry();
        const cockpit = yield* makeCockpit({
          client: makeFakeNode({
            projectsPerWorkspace: 1,
            sessionsPerProject: 1,
            workspaces: 1,
          }).client,
          instance: Effect.succeed("instance_one"),
          nodeId: "local",
          registry,
        }).pipe(
          Effect.provide(
            Layer.succeed(NodeChanges, {
              watch: () => Stream.fromQueue(queue),
            }),
          ),
          Effect.provideService(ReadAdmission, admission),
        );
        yield* TestClock.adjust("9 seconds");
        yield* settle;
        const waiting = yield* cockpit.current;
        assert.equal(waiting.status, "loading");
        assert.ok(
          (yield* registry.nodes).every(
            (node) => node.health !== "unreachable",
          ),
        );

        yield* TestClock.adjust("1 second");
        yield* settle;
        assert.equal((yield* cockpit.current).status, "ready");
        assert.equal((yield* registry.nodes)[0]?.health, "ready");
      }),
    ).pipe(Effect.provide(TestClock.layer())),
  ));
