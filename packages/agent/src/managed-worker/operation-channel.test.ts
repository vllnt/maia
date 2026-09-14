import assert from "node:assert/strict";
import test from "node:test";

import { Deferred, Effect, Exit, Fiber, Scope } from "effect";
import { TestClock } from "effect/testing";

import {
  makeWorkerInputFramer,
  makeWorkerOperationChannel,
  WorkerLineOutput,
  workerLineOutputLayer,
} from "./operation-channel.js";
import { parseManagedPiWorkerCommand } from "./protocol.js";
import { ManagedPiWorker } from "./worker.js";

const response = (requestId: string, result: unknown = true) =>
  JSON.stringify({
    requestId,
    result,
    schemaVersion: "maia.agent-worker-operation/v1",
  });

void test("correlates opaque replies, rejects busy, ignores wrong and late IDs, routes commands", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const written = yield* Deferred.make<string>();
        const channel = yield* makeWorkerOperationChannel.pipe(
          Effect.provide(
            workerLineOutputLayer((line) =>
              Deferred.succeed(written, line).pipe(Effect.asVoid),
            ),
          ),
        );
        const first = yield* Effect.forkChild(
          channel.request({ method: "session.show" }),
        );
        const line = yield* Deferred.await(written);
        assert.equal(JSON.parse(line).requestId, "operation-1");
        assert.equal((yield* Effect.exit(channel.request({})))._tag, "Failure");
        assert.equal(yield* channel.accept(response("wrong")), true);
        const command = JSON.stringify({
          requestId: "ordinary",
          type: "shutdown",
        });
        assert.equal(yield* channel.accept(command), false);
        assert.equal(parseManagedPiWorkerCommand(command).type, "shutdown");
        yield* channel.accept(response("operation-1", [false, 7, "opaque"]));
        assert.deepEqual(yield* Fiber.join(first), [false, 7, "opaque"]);
        yield* channel.accept(response("operation-1"));
        yield* channel.close;
        assert.equal((yield* Effect.exit(channel.request({})))._tag, "Failure");
      }),
    ),
  ));

void test("caller interruption releases slot and late replies cannot satisfy its successor", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const written = yield* Deferred.make<boolean>();
        const channel = yield* makeWorkerOperationChannel.pipe(
          Effect.provide(
            workerLineOutputLayer(() =>
              Deferred.succeed(written, true).pipe(Effect.asVoid),
            ),
          ),
        );
        const first = yield* Effect.forkChild(channel.request({}));
        yield* Deferred.await(written);
        yield* Fiber.interrupt(first);
        const second = yield* Effect.forkChild(channel.request({}));
        yield* Effect.yieldNow;
        yield* channel.accept(response("operation-1"));
        yield* channel.accept(response("operation-2", "second"));
        assert.equal(yield* Fiber.join(second), "second");
      }),
    ),
  ));

void test("owner close interrupts a blocked write and fences retained capability", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const scope = yield* Scope.make();
        const entered = yield* Deferred.make<boolean>();
        const channel = yield* makeWorkerOperationChannel.pipe(
          Effect.provide(
            workerLineOutputLayer(() =>
              Deferred.succeed(entered, true).pipe(
                Effect.andThen(Effect.never),
              ),
            ),
          ),
          Scope.provide(scope),
        );
        const request = yield* Effect.forkChild(channel.request({}));
        yield* Deferred.await(entered);
        yield* Scope.close(scope, Exit.void);
        assert.equal((yield* Fiber.await(request))._tag, "Failure");
        assert.equal((yield* Effect.exit(channel.request({})))._tag, "Failure");
      }),
    ),
  ));

void test("deadline includes blocked output and expires at exactly five seconds", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const entered = yield* Deferred.make<boolean>();
        const channel = yield* makeWorkerOperationChannel.pipe(
          Effect.provide(
            workerLineOutputLayer(() =>
              Deferred.succeed(entered, true).pipe(
                Effect.andThen(Effect.never),
              ),
            ),
          ),
        );
        const request = yield* Effect.forkChild(channel.request({}));
        yield* Deferred.await(entered);
        yield* TestClock.adjust("5 seconds");
        assert.equal((yield* Fiber.await(request))._tag, "Failure");
      }),
    ).pipe(Effect.provide(TestClock.layer())),
  ));

void test("frames split UTF-8 with exactly 65536 JSON bytes plus LF", () => {
  const framer = makeWorkerInputFramer();
  const frame = `"${"a".repeat(65_530)}😀"`;
  const bytes = Buffer.from(`${frame}\n`);
  assert.equal(bytes.length, 65_537);
  assert.deepEqual(framer.push(bytes.subarray(0, 65_533)), []);
  assert.deepEqual(framer.push(bytes.subarray(65_533)), [frame]);
  framer.end();
  assert.throws(() => makeWorkerInputFramer().push(Buffer.alloc(65_537, 97)));
  assert.throws(() => makeWorkerInputFramer().push(Uint8Array.from([255, 10])));
  const truncated = makeWorkerInputFramer();
  truncated.push(Buffer.from("{}"));
  assert.throws(() => {
    truncated.end();
  });
});

void test("ordinary output and operation requests share one serialized sink", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const entered = yield* Deferred.make<boolean>();
        const release = yield* Deferred.make<boolean>();
        const requested = yield* Deferred.make<string>();
        const lines: string[] = [];
        const layer = workerLineOutputLayer((line) =>
          Effect.gen(function* () {
            lines.push(line);
            if (line === "ordinary\n") {
              yield* Deferred.succeed(entered, true);
              yield* Deferred.await(release);
            } else yield* Deferred.succeed(requested, line);
          }),
        );
        yield* Effect.gen(function* () {
          const sink = yield* WorkerLineOutput;
          const channel = yield* makeWorkerOperationChannel;
          const ordinary = yield* Effect.forkChild(sink.write("ordinary\n"));
          yield* Deferred.await(entered);
          const request = yield* Effect.forkChild(
            channel.request({ method: "opaque" }),
          );
          yield* Effect.yieldNow;
          assert.deepEqual(lines, ["ordinary\n"]);
          yield* Deferred.succeed(release, true);
          yield* Fiber.join(ordinary);
          const line = yield* Deferred.await(requested);
          assert.equal(lines.length, 2);
          assert.equal(JSON.parse(line).requestId, "operation-1");
          yield* channel.accept(response("operation-1", "reply"));
          assert.equal(yield* Fiber.join(request), "reply");
        }).pipe(Effect.provide(layer));
      }),
    ),
  ));

void test("session factory receives scoped capability separately from initialization", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const channel = yield* makeWorkerOperationChannel.pipe(
          Effect.provide(workerLineOutputLayer(() => Effect.void)),
        );
        const input = {
          agentDirectory: "/unused-agent",
          history: [],
          protocolVersion: 1,
          requestId: "initialize-port",
          sessionId: "session-port",
          type: "initialize",
          workingDirectory: "/unused-workspace",
        } as const;
        const worker = new ManagedPiWorker(
          () => {
            /* This fixture ignores output. */
          },
          (received, capabilities) =>
            Effect.runPromise(
              Effect.sync(() => {
                assert.equal(received, input);
                assert.equal(Object.hasOwn(received, "operations"), false);
                assert.equal(capabilities.operations, channel);
                return {
                  abort: () => Effect.runPromise(Effect.void),
                  dispose: () => {
                    /* This fixture ignores output. */
                  },
                  messages: [],
                  prompt: () => Effect.runPromise(Effect.void),
                  sessionId: "fake-session",
                };
              }),
            ),
          { operations: channel },
        );
        yield* Effect.promise(() => worker.handle(input));
        yield* Effect.promise(() => worker.close());
        yield* channel.close;
        assert.equal((yield* Effect.exit(channel.request({})))._tag, "Failure");
      }),
    ),
  ));
