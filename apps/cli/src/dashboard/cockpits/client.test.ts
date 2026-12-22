import assert from "node:assert/strict";
import test from "node:test";

import {
  CockpitError,
  mutate,
  read,
  REQUEST_DEADLINE_MILLISECONDS,
} from "@maiaos/client-core/cockpit";
import * as Clock from "effect/Clock";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import { TestClock } from "effect/testing";

import {
  type CliNodeConnection,
  makeCliNodeOperations,
} from "../../local-node/index.js";
import { runWithCliServices } from "../../testing/cli.js";
import {
  effectTransport,
  type ScriptedAnswer,
  scriptedConnection,
  settle,
  stepTo,
} from "../../testing/scripted-node.js";

import { makeCockpitClient } from "./client.js";
import { holdConnection, UNANSWERED_BEFORE_LOST } from "./node-connection.js";

const APPROVAL = {
  approvalId: "approval_1",
  commandId: "command_1",
  decision: "approve",
  requestDigest: `sha256:${"c".repeat(64)}`,
} as const;

/** The Node's admission is full: the request did not run. */
const SATURATED: ScriptedAnswer = {
  error: {
    code: "saturated",
    message: "The Node is full.",
    retryable: true,
    saturation: "admission",
  },
  ok: false,
};

/** The Node's answer to one request: after a delay on the test clock, or never. */
type Answer = {
  readonly after: Duration.Input;
  readonly answer?: ScriptedAnswer;
};

/** A Node that answers its nth request with `script(n)`, recording when each arrived. */
const timedNode = (script: (attempt: number) => Answer) =>
  Effect.map(Effect.context(), (context) => {
    const sent: bigint[] = [];
    const transport = effectTransport(context, () =>
      Effect.gen(function* () {
        sent.push(yield* Clock.monotonicTimeNanos);
        const { after, answer } = script(sent.length);
        yield* Effect.sleep(after);
        return answer ?? (yield* Effect.never);
      }),
    );
    return { connection: scriptedConnection(transport), sent };
  });

/** Client-core's real `mutate` of an approval, through the dashboard's adapter over `connection`. */
const approve = (connection: CliNodeConnection) =>
  Effect.scoped(
    Effect.gen(function* () {
      const held = yield* holdConnection(() => Effect.succeed(connection));
      const client = makeCockpitClient(
        held,
        yield* Effect.context<SecureRandom.SecureRandom>(),
      );
      return yield* mutate("approval.respond", (options) =>
        client.respondToApproval(APPROVAL, options),
      );
    }),
  );

/** Runs an effect on the test Clock with a wall clock a test moves, apart from monotonic time and sleeps. */
const withSkewedWallClock =
  (skew: { millis: number }) =>
  <TValue, TError, TServices>(
    effect: Effect.Effect<TValue, TError, TServices>,
  ) =>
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

/** The cockpit's error, or undefined for a success or a request still running. */
const errorOf = <TValue>(exit: Exit.Exit<TValue, CockpitError> | undefined) => {
  if (exit === undefined || Exit.isSuccess(exit)) return;
  const error = Exit.findErrorOption(exit);
  return error._tag === "Some" ? error.value : undefined;
};

/**
 * An approval against `script`; with `skewAt`, the wall clock steps back 1 s
 * at that instant. `beforeDeadline` is its error 1 ms before the deadline.
 */
const deadlineCase = (script: (attempt: number) => Answer, skewAt?: number) =>
  Effect.gen(function* () {
    const node = yield* timedNode(script);
    const skew = { millis: 0 };
    const fiber = yield* Effect.forkChild(
      approve(node.connection).pipe(withSkewedWallClock(skew)),
    );
    yield* settle;
    if (skewAt !== undefined) {
      yield* stepTo(skewAt);
      skew.millis = -1000;
    }
    yield* stepTo(REQUEST_DEADLINE_MILLISECONDS - 1);
    const beforeDeadline = errorOf(fiber.pollUnsafe());
    yield* stepTo(REQUEST_DEADLINE_MILLISECONDS + 100);
    const exit = yield* Effect.exit(Fiber.join(fiber));
    return { beforeDeadline, error: errorOf(exit), sent: node.sent };
  }).pipe(Effect.provide(TestClock.layer()));

const notSent = (error: CockpitError | undefined) => {
  assert.deepEqual([error?.reason, error?.code], ["refused", "saturated"]);
};

void test("an approval refused on every attempt, 1.1 s each, ends not sent before the deadline", () =>
  runWithCliServices(
    Effect.gen(function* () {
      const result = yield* deadlineCase(() => ({
        after: "1100 millis",
        answer: SATURATED,
      }));
      notSent(result.beforeDeadline);
      assert.ok(result.sent.length > 1);
    }),
  ));

/** The first refusal arrives at 4.8 s; later ones take 500 ms. */
const lateFirstRefusal = (attempt: number): Answer => ({
  after: attempt === 1 ? "4800 millis" : "500 millis",
  answer: SATURATED,
});

void test("a first refusal at 4.8 s ends not sent before the deadline", () =>
  runWithCliServices(
    Effect.gen(function* () {
      notSent((yield* deadlineCase(lateFirstRefusal)).beforeDeadline);
    }),
  ));

void test("a first refusal at 4.8 s ends not sent when the wall clock steps back 1 s mid-request", () =>
  runWithCliServices(
    Effect.gen(function* () {
      notSent((yield* deadlineCase(lateFirstRefusal, 4800)).beforeDeadline);
    }),
  ));

void test("an attempt that never answers ends as outcome_unknown at the deadline", () =>
  runWithCliServices(
    Effect.gen(function* () {
      const result = yield* deadlineCase(() => ({ after: "0 millis" }));
      assert.equal(result.beforeDeadline, undefined);
      assert.equal(result.error?.reason, "outcome_unknown");
    }),
  ));

void test("a Node's refusal reaches client-core as refused with its detail", () =>
  runWithCliServices(
    Effect.gen(function* () {
      const { beforeDeadline } = yield* deadlineCase(() => ({
        after: "100 millis",
        answer: {
          error: {
            code: "approval_expired",
            message: "The approval expired before this answer.",
            retryable: false,
          },
          ok: false,
        },
      }));
      assert.ok(beforeDeadline instanceof CockpitError);
      assert.deepEqual(
        [beforeDeadline.reason, beforeDeadline.code, beforeDeadline.detail],
        [
          "refused",
          "approval_expired",
          "The approval expired before this answer.",
        ],
      );
    }),
  ));

const alwaysSaturated = (): Answer => ({
  after: "1100 millis",
  answer: SATURATED,
});

void test("without a deadline the adapter retries as every other CLI command does", () =>
  runWithCliServices(
    Effect.gen(function* () {
      const adapter = yield* timedNode(alwaysSaturated);
      const command = yield* timedNode(alwaysSaturated);
      const fibers = yield* Effect.all([
        Effect.forkChild(
          Effect.scoped(
            Effect.gen(function* () {
              const held = yield* holdConnection(() =>
                Effect.succeed(adapter.connection),
              );
              const client = makeCockpitClient(
                held,
                yield* Effect.context<SecureRandom.SecureRandom>(),
              );
              return yield* Effect.flip(
                Effect.tryPromise(() =>
                  client.respondToApproval(APPROVAL, {
                    messageId: "message_1",
                  }),
                ),
              );
            }),
          ),
        ),
        Effect.forkChild(
          makeCliNodeOperations({
            connector: () => Effect.succeed(command.connection),
          }).runNodeClientOperation((client, options) =>
            client.respondToApproval(APPROVAL, options),
          ),
        ),
      ]);
      yield* stepTo(30_000);
      yield* Fiber.joinAll(fibers);
      assert.ok(adapter.sent.length > 1);
      assert.equal(adapter.sent.length, command.sent.length);
    }).pipe(Effect.provide(TestClock.layer())),
  ));

void test("reads the deadline ends unanswered, three in a row, drop the connection and the next read goes to a new one", () =>
  runWithCliServices(
    Effect.scoped(
      Effect.gen(function* () {
        const hung = yield* timedNode(() => ({ after: "0 millis" }));
        const fresh = yield* timedNode(() => ({
          after: "0 millis",
          answer: {
            ok: true,
            result: { attention: [], items: [], method: "session.list" },
          },
        }));
        const opens = { count: 0 };
        const held = yield* holdConnection(() =>
          Effect.sync(() => {
            opens.count += 1;
            return opens.count === 1 ? hung.connection : fresh.connection;
          }),
        );
        const client = makeCockpitClient(
          held,
          yield* Effect.context<SecureRandom.SecureRandom>(),
        );
        const list = Effect.exit(
          read("session.list", (options) =>
            client.listSessions({ afterCursor: "0", limit: 1 }, options),
          ),
        );
        const reads = yield* Effect.forkChild(
          Effect.forEach(
            Array.from({ length: UNANSWERED_BEFORE_LOST }),
            () => list,
          ),
        );
        yield* stepTo(UNANSWERED_BEFORE_LOST * REQUEST_DEADLINE_MILLISECONDS);
        const timedOut = yield* Fiber.join(reads);
        assert.deepEqual(
          timedOut.map((exit) => errorOf(exit)?.code),
          [1, 2, 3].map(() => "timed_out"),
        );
        assert.equal(opens.count, 2);
        const next = yield* Effect.forkChild(list);
        yield* settle;
        assert.ok(Exit.isSuccess(yield* Fiber.join(next)));
        assert.deepEqual(
          [hung.sent.length, fresh.sent.length],
          [UNANSWERED_BEFORE_LOST, 1],
        );
      }),
    ).pipe(Effect.provide(TestClock.layer())),
  ));
