import type { Writable } from "node:stream";

import { NodeWS } from "@effect/platform-node-shared/NodeSocket";
import { MAX_NODE_API_OBSERVATION_FRAME_BYTES } from "@maiaos/protocol";
import { Deferred, Effect, Queue, type Scope } from "effect";
import { describe, expect, it } from "vitest";

const chunkLimit = 256 * 1024;
const batchSize = 1024;
const empty = Buffer.alloc(0);
const maskByte = 90;

// ws exposes Receiver at runtime; its current declarations omit this export and counters.
type NativeReceiver = Writable & {
  readonly _bufferedBytes: number;
  readonly _buffers: readonly Buffer[];
};
const NATIVE_RECEIVER = (
  NodeWS as unknown as {
    // eslint-disable-next-line @typescript-eslint/naming-convention -- ws owns this native export name.
    readonly Receiver: new (
      options: NodeWS.ServerOptions & { readonly isServer: boolean },
    ) => NativeReceiver;
  }
).Receiver;

const frameHeader = (length: number): Buffer => {
  const header = Buffer.alloc(14, maskByte);
  header[0] = 0x81;
  header[1] = 255;
  header.writeBigUInt64BE(BigInt(length), 2);
  return header;
};

const acquireReceiver = Effect.gen(function* () {
  const defaults = yield* Effect.acquireRelease(
    Effect.sync(
      () =>
        new NodeWS.WebSocketServer({
          autoPong: false,
          maxPayload: MAX_NODE_API_OBSERVATION_FRAME_BYTES,
          noServer: true,
          perMessageDeflate: false,
        }),
    ),
    (server) =>
      Effect.callback<true, Error>((resume) => {
        server.close((error) => {
          resume(error ? Effect.fail(error) : Effect.succeed(true));
        });
      }).pipe(Effect.orDie),
  );
  expect(defaults.options).toMatchObject({
    allowSynchronousEvents: true,
    maxBufferedChunks: chunkLimit,
    maxFragments: 16_384,
    maxPayload: chunkLimit,
    perMessageDeflate: false,
  });
  const messages = yield* Effect.acquireRelease(
    Queue.make<{ readonly binary: boolean; readonly data: Buffer }>({
      capacity: 2,
      strategy: "dropping",
    }),
    Queue.shutdown,
  );
  const error = yield* Deferred.make<Error>();
  const closed = yield* Deferred.make<true>();
  const receiver = yield* Effect.acquireRelease(
    Effect.sync(() => {
      const value = new NATIVE_RECEIVER({
        ...defaults.options,
        isServer: true,
      });
      value.on("message", (data: Buffer, binary: boolean) => {
        if (!Queue.offerUnsafe(messages, { binary, data }))
          value.destroy(new Error("Receiver fixture message cap exceeded."));
      });
      value.on("error", (failure: Error) => {
        Deferred.doneUnsafe(error, Effect.succeed(failure));
      });
      value.once("close", () => {
        Deferred.doneUnsafe(closed, Effect.succeed(true));
      });
      return value;
    }),
    (value) =>
      Effect.sync(() => {
        value.destroy();
      }).pipe(Effect.andThen(Deferred.await(closed))),
  );
  return {
    error,
    messages,
    receive: Queue.take(messages).pipe(
      Effect.raceFirst(Deferred.await(error).pipe(Effect.flatMap(Effect.fail))),
    ),
    receiver,
  };
});

// Batch the Effect scheduling; each write remains a distinct native input chunk.
const feed = (
  receiver: NativeReceiver,
  count: number,
  chunk: (index: number) => Buffer,
) =>
  Effect.forEach(
    Array.from({ length: Math.ceil(count / batchSize) }),
    (_, batch) =>
      Effect.sync(() => {
        const start = batch * batchSize;
        const end = Math.min(count, start + batchSize);
        Array.from({ length: end - start }).forEach((_, offset) => {
          receiver.write(chunk(start + offset));
        });
      }).pipe(Effect.andThen(Effect.yieldNow)),
    { discard: true },
  );

const scopedTest = <TError>(
  program: Effect.Effect<void, TError, Scope.Scope>,
) =>
  Effect.runPromise(program.pipe(Effect.timeout("10 seconds"), Effect.scoped));

describe("pinned Node API native receiver chunk accounting", () => {
  it(
    "assembles two maximum frames from 64-byte chunks without reaching the chunk guard",
    () =>
      scopedTest(
        Effect.gen(function* () {
          const fixture = yield* acquireReceiver;
          const payload = Buffer.alloc(
            MAX_NODE_API_OBSERVATION_FRAME_BYTES,
            0x78 ^ maskByte,
          );
          // One-byte completion stalled in a separate Vitest probe's final native write.
          // Keep this regression bounded; standalone completion is not a parser CPU bound.
          const chunkBytes = 64;
          const count = payload.length / chunkBytes;
          yield* Effect.forEach([0, 1], () =>
            Effect.gen(function* () {
              yield* Effect.sync(() => {
                fixture.receiver.write(frameHeader(payload.length));
              });
              yield* feed(fixture.receiver, count - 1, (index) =>
                payload.subarray(index * chunkBytes, (index + 1) * chunkBytes),
              );
              expect(fixture.receiver._buffers.length).toBe(count - 1);
              expect(fixture.receiver._bufferedBytes).toBe(
                payload.length - chunkBytes,
              );
              expect(yield* Queue.size(fixture.messages)).toBe(0);
              expect(yield* Deferred.isDone(fixture.error)).toBe(false);
              yield* Effect.sync(() => {
                fixture.receiver.write(
                  payload.subarray(payload.length - chunkBytes),
                );
              });
              const frame = yield* fixture.receive;
              expect(frame.binary).toBe(false);
              expect(
                frame.data.equals(Buffer.alloc(payload.length, 0x78)),
              ).toBe(true);
              expect(fixture.receiver._buffers).toHaveLength(0);
              expect(fixture.receiver._bufferedBytes).toBe(0);
              expect(fixture.receiver.errored).toBeNull();
              expect(yield* Queue.size(fixture.messages)).toBe(0);
              expect(yield* Deferred.isDone(fixture.error)).toBe(false);
            }),
          );
        }),
      ),
    15_000,
  );

  it(
    "destroys an incomplete receiver with one-byte chunks on scope exit",
    () =>
      scopedTest(
        Effect.gen(function* () {
          const receiver = yield* Effect.gen(function* () {
            const fixture = yield* acquireReceiver;
            const payload = Buffer.alloc(chunkLimit - 1, 0x78 ^ maskByte);
            yield* Effect.sync(() => {
              fixture.receiver.write(frameHeader(chunkLimit));
            });
            yield* feed(fixture.receiver, payload.length, (index) =>
              payload.subarray(index, index + 1),
            );
            expect(fixture.receiver._buffers).toHaveLength(chunkLimit - 1);
            expect(fixture.receiver._bufferedBytes).toBe(chunkLimit - 1);
            expect(yield* Queue.size(fixture.messages)).toBe(0);
            expect(yield* Deferred.isDone(fixture.error)).toBe(false);
            return fixture.receiver;
          }).pipe(Effect.scoped);
          expect(receiver.destroyed).toBe(true);
          expect(receiver.closed).toBe(true);
        }),
      ),
    15_000,
  );

  it(
    "counts synthetic empty receiver writes and rejects the next chunk at the exact default cap",
    () =>
      scopedTest(
        Effect.gen(function* () {
          const fixture = yield* acquireReceiver;
          yield* Effect.sync(() => {
            fixture.receiver.write(frameHeader(chunkLimit));
          });
          yield* feed(fixture.receiver, chunkLimit, () => empty);
          expect(fixture.receiver._buffers).toHaveLength(chunkLimit);
          expect(fixture.receiver._bufferedBytes).toBe(0);
          expect(yield* Deferred.isDone(fixture.error)).toBe(false);
          yield* Effect.sync(() => {
            fixture.receiver.write(Buffer.from([0x78 ^ maskByte]));
          });
          expect(yield* Deferred.await(fixture.error)).toMatchObject({
            code: "WS_ERR_TOO_MANY_BUFFERED_PARTS",
            message: "Too many buffered chunks",
          });
          expect(yield* Queue.size(fixture.messages)).toBe(0);
        }),
      ),
    15_000,
  );

  it("rejects a declared frame above the byte cap before buffering its payload", () =>
    scopedTest(
      Effect.gen(function* () {
        const fixture = yield* acquireReceiver;
        yield* Effect.sync(() => {
          fixture.receiver.write(frameHeader(chunkLimit + 1));
        });
        expect(yield* Deferred.await(fixture.error)).toMatchObject({
          code: "WS_ERR_UNSUPPORTED_MESSAGE_LENGTH",
        });
        expect(yield* Queue.size(fixture.messages)).toBe(0);
      }),
    ));
});
