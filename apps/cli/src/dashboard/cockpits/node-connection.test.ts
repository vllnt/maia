import assert from "node:assert/strict";
import test from "node:test";

import { MaiaClientError } from "@maiaos/sdk";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Scope from "effect/Scope";
import { TestClock } from "effect/testing";

import type { CliNodeConnection } from "../../local-node/index.js";
import { runWithCliServices } from "../../testing/cli.js";
import {
  answeringTransport,
  scriptedConnection,
  settle,
} from "../../testing/scripted-node.js";

import { holdConnection, UNANSWERED_BEFORE_LOST } from "./node-connection.js";

const SECOND = 1_000_000_000n;

const connection = (): CliNodeConnection =>
  scriptedConnection(answeringTransport("unused"));

/** The reason a request that found no connection names, and its detail. */
const noConnection = (error: MaiaClientError): readonly unknown[] => {
  const cause: unknown = error.cause;
  return cause !== null && typeof cause === "object"
    ? [Reflect.get(cause, "reason"), Reflect.get(cause, "detail")]
    : [];
};

/** Advances the test clock one second at a time, letting each attempt run. */
const advance = (seconds: number) =>
  Effect.forEach(
    Array.from({ length: seconds }),
    () => TestClock.adjust("1 second").pipe(Effect.andThen(settle)),
    { discard: true },
  );

const remoteRefusal = (code: string) =>
  new MaiaClientError("remote_error", "Refused.", {
    remoteError: { code, message: "Refused.", retryable: true },
  });

/** Each way an attempt to open a Node can fail, with the detail a request then names. */
const FAILURES: readonly (readonly [unknown, string | undefined])[] = [
  [
    new MaiaClientError(
      "transport_failure",
      "The Maia Node API could not be discovered.",
    ),
    "The Maia Node API could not be discovered.",
  ],
  [remoteRefusal("authentication_failed"), "Refused."],
  [remoteRefusal("node_unavailable"), "Refused."],
  // A Maia error's message is Maia's own wording; another error's may name a path.
  [
    new Error("ENOENT: open '/home/u/.maia/profiles/default/node.json'"),
    undefined,
  ],
  ["not an error", undefined],
];

void test("a failed open retries after 2 s, doubling to 30 s, whatever failed", () =>
  runWithCliServices(
    Effect.forEach(
      FAILURES,
      ([failure, detail]) =>
        Effect.scoped(
          Effect.gen(function* () {
            const attempts: bigint[] = [];
            const held = yield* holdConnection(() =>
              Effect.flatMap(Clock.monotonicTimeNanos, (at) => {
                attempts.push(at);
                return Effect.fail(failure);
              }),
            );
            const refused = yield* Effect.flip(held.current);
            assert.deepEqual(noConnection(refused), [
              "node_unreachable",
              detail,
            ]);
            assert.equal(attempts.length, 1);

            yield* advance(90);
            const gaps = attempts
              .slice(1)
              .map((at, index) => (at - (attempts[index] ?? 0n)) / SECOND);
            assert.deepEqual(gaps, [2n, 4n, 8n, 16n, 30n, 30n]);
          }),
        ),
      { discard: true },
    ).pipe(Effect.provide(TestClock.layer())),
  ));

void test("a request without a held connection fails at once and opens none; lose reopens at once", () =>
  runWithCliServices(
    Effect.scoped(
      Effect.gen(function* () {
        const first = connection();
        const second = connection();
        const reopen = yield* Deferred.make<CliNodeConnection>();
        const opened = { count: 0 };
        const held = yield* holdConnection(() =>
          Effect.suspend(() => {
            opened.count += 1;
            if (opened.count === 1) return Effect.succeed(first);
            if (opened.count === 2) return Deferred.await(reopen);
            return Effect.fail(
              new MaiaClientError("transport_failure", "The Node is down."),
            );
          }),
        );
        assert.equal(yield* held.current, first);

        yield* held.lose(first);
        yield* settle;
        assert.equal(opened.count, 2);
        const waiting = yield* Effect.forEach([1, 2, 3], () =>
          Effect.flip(held.current),
        );
        assert.deepEqual(
          waiting.map((error) => noConnection(error)[0]),
          ["node_connecting", "node_connecting", "node_connecting"],
        );
        assert.equal(opened.count, 2);

        yield* Deferred.succeed(reopen, second);
        yield* settle;
        assert.equal(yield* held.current, second);
        // Losing a connection no longer held changes nothing.
        yield* held.lose(first);
        yield* settle;
        assert.equal(yield* held.current, second);
        assert.equal(opened.count, 2);

        yield* held.lose(second);
        yield* settle;
        assert.equal(opened.count, 3);
        const down = yield* Effect.forEach([1, 2, 3], () =>
          Effect.flip(held.current),
        );
        assert.deepEqual(
          down.map((error) => noConnection(error)),
          [1, 2, 3].map(() => ["node_unreachable", "The Node is down."]),
        );
        assert.equal(opened.count, 3);
        yield* advance(2);
        assert.equal(opened.count, 4);
      }),
    ).pipe(Effect.provide(TestClock.layer())),
  ));

void test("each connection opens in a scope of its own, which its loss or a failed open closes", () =>
  runWithCliServices(
    Effect.scoped(
      Effect.gen(function* () {
        const closed: boolean[] = [];
        const first = connection();
        const held = yield* holdConnection((scope) =>
          Effect.gen(function* () {
            const attempt = closed.push(false) - 1;
            yield* Scope.addFinalizer(
              scope,
              Effect.sync(() => {
                closed[attempt] = true;
              }),
            );
            if (attempt === 1) return yield* Effect.fail(new Error("Down."));
            return attempt === 0 ? first : connection();
          }),
        );
        assert.equal(yield* held.current, first);
        assert.deepEqual(closed, [false]);

        yield* held.lose(first);
        yield* settle;
        assert.deepEqual(closed, [true, true]);
        yield* advance(2);
        assert.deepEqual(closed, [true, true, false]);
      }),
    ).pipe(Effect.provide(TestClock.layer())),
  ));

void test("the third request in a row left unanswered drops the connection, and an answer starts the count again", () =>
  runWithCliServices(
    Effect.scoped(
      Effect.gen(function* () {
        const opened: CliNodeConnection[] = [];
        const held = yield* holdConnection(() =>
          Effect.sync(() => {
            const next = connection();
            opened.push(next);
            return next;
          }),
        );
        const first = yield* held.current;
        const unanswered = (count: number, on = first) =>
          Effect.forEach(
            Array.from({ length: count }),
            () => held.heard(on, false),
            { discard: true },
          );
        yield* unanswered(UNANSWERED_BEFORE_LOST - 1);
        yield* held.heard(first, true);
        yield* unanswered(UNANSWERED_BEFORE_LOST - 1);
        yield* settle;
        assert.equal(yield* held.current, first);

        yield* unanswered(1);
        yield* settle;
        assert.equal(opened.length, 2);
        assert.equal(yield* held.current, opened[1]);
        // A request on a connection no longer held changes nothing.
        yield* unanswered(UNANSWERED_BEFORE_LOST);
        yield* settle;
        assert.equal(opened.length, 2);
      }),
    ).pipe(Effect.provide(TestClock.layer())),
  ));
