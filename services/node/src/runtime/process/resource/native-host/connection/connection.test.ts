import { it as effectIt } from "@effect/vitest";
import {
  Deferred,
  Effect,
  Exit,
  Fiber,
  FiberSet,
  Option,
  Ref,
  Scope,
  Semaphore,
  Stream,
} from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import {
  processResourcePolicy,
  type RegisteredProcessResourceLaunchRequest,
} from "../../contract/index.js";
import type { NativeProcessHostTransport } from "../contract/index.js";
import {
  decodeProcessHostMessage,
  encodeProcessHostMessage,
  makeProcessHostPreparedReceipt,
  PROCESS_HOST_FRAME_HEADER_BYTES,
  PROCESS_HOST_NONCE_BYTES,
  type ProcessHostLease,
  type ProcessHostMessage,
  processHostMessageType,
} from "../protocol/index.js";

import { NativeProcessHostConnection } from "./connection.js";
import { makeNativeProcessHostOutput } from "./output.js";

const terminalId = "terminal_fence_interruption";

const request: RegisteredProcessResourceLaunchRequest = {
  arguments_: ["-l"],
  environment: { ["LANG"]: "C" },
  executable: "/bin/zsh",
  interactiveTerminal: {
    columns: 80,
    generation: 1,
    nativeOperationSequence: 1,
    rows: 24,
    terminalId,
  },
  limits: {
    maximumCpuTimeMilliseconds: 60_000,
    maximumMemoryBytes: 512 * 1024 * 1024,
    maximumProcessCount: 16,
    maximumWallTimeMilliseconds: 120_000,
  },
  owner: {
    kind: "interactive-terminal",
    terminalId,
    workspaceId: "workspace_terminal_fence",
  },
  selectedTier: "local_user_interactive_terminal",
  standardInput: "pipe",
  streamLimits: {
    maximumDataChunkBytes: 32 * 1024,
    maximumPendingInputBytes: 64 * 1024,
    maximumPendingOutputBytes: 256 * 1024,
  },
  workingDirectory: "/tmp",
};

type FixtureLease = {
  readonly keep: Effect.Effect<void>;
  readonly lease: ProcessHostLease;
};

const makeStartedTerminalConnection = Effect.fnUntraced(function* (
  fibers?: FiberSet.FiberSet,
  leased?: FixtureLease,
) {
  const aborts = yield* Ref.make(0);
  const aborted = yield* Deferred.make<true>();
  const closes = yield* Ref.make(0);
  const closed = yield* Deferred.make<true>();
  const transportEvents = yield* Ref.make<readonly ("abort" | "close")[]>([]);
  const terminalDispatched = yield* Deferred.make<true>();
  const nextTerminalDispatched = yield* Deferred.make<true>();
  const writes = yield* Ref.make<readonly Buffer[]>([]);
  const helperExit = yield* Deferred.make<{
    readonly code: null | number;
    readonly signal: null | string;
  }>();
  const helperGone = yield* Deferred.make<true>();
  const transport: NativeProcessHostTransport = {
    abortHelper: Ref.update(aborts, (value) => value + 1).pipe(
      Effect.andThen(
        Ref.update(transportEvents, (all) => [...all, "abort" as const]),
      ),
      Effect.andThen(Deferred.succeed(aborted, true)),
      Effect.asVoid,
    ),
    closeInput: Ref.update(closes, (value) => value + 1).pipe(
      Effect.andThen(
        Ref.update(transportEvents, (all) => [...all, "close" as const]),
      ),
      Effect.andThen(Deferred.succeed(closed, true)),
      Effect.asVoid,
    ),
    exit: Deferred.await(helperExit),
    ...(leased === undefined ? {} : { keep: leased.keep }),
    read: Stream.fromEffectDrain(Deferred.await(helperGone)),
    write: (bytes) =>
      Ref.modify(writes, (frames) => {
        const next = [...frames, Buffer.from(bytes)];
        return [next.length, next] as const;
      }).pipe(
        Effect.flatMap((count) => {
          if (count === 3) return Deferred.succeed(terminalDispatched, true);
          if (count === 4)
            return Deferred.succeed(nextTerminalDispatched, true);
          return Effect.succeed(false);
        }),
        Effect.asVoid,
      ),
  };
  const nonce = Buffer.alloc(PROCESS_HOST_NONCE_BYTES, 90);
  const inputAdmission = yield* Semaphore.make(
    request.streamLimits.maximumPendingInputBytes,
  );
  const terminalAdmission = yield* Semaphore.make(1);
  const connection = yield* NativeProcessHostConnection.make({
    fibers: fibers ?? (yield* FiberSet.make()),
    inputAdmission,
    nonce,
    output: yield* makeNativeProcessHostOutput(
      request.streamLimits.maximumPendingOutputBytes,
    ),
    protocolAdmission: yield* Semaphore.make(1),
    releaseAdmission: Effect.void,
    request,
    serializedInbound: false,
    terminalAdmission,
    transport,
  });
  yield* connection.launch({
    body: {
      ...request,
      environment: { ["LANG"]: "C" },
      targetTriple: "darwin-arm64",
    },
    type: processHostMessageType.launch,
  });
  const [launchFrame] = yield* Ref.get(writes);
  if (launchFrame === undefined) return yield* Effect.die("missing launch");
  yield* connection.acceptChunk(
    encodeProcessHostMessage(nonce, {
      body: {
        capabilityBitmap: 1n << 3n,
        receipt: makeProcessHostPreparedReceipt(
          nonce,
          launchFrame.subarray(PROCESS_HOST_FRAME_HEADER_BYTES),
        ),
        selectedTier: "local_user_interactive_terminal",
        targetTriple: "darwin-arm64",
      },
      type: processHostMessageType.prepared,
    }),
  );
  if (leased !== undefined) yield* connection.sendLease(leased.lease);
  yield* connection.sendStart;
  yield* connection.acceptChunk(
    encodeProcessHostMessage(nonce, {
      body: {
        monotonicTimeNanoseconds: 1n,
        terminal: {
          generation: 1,
          nativeOperationSequence: 1,
          terminalId,
        },
      },
      type: processHostMessageType.started,
    }),
  );
  const control = connection.terminalControl;
  if (control === undefined) return yield* Effect.die("missing control");
  return {
    aborted,
    aborts,
    closed,
    closes,
    connection,
    control,
    helperGone,
    inputAdmission,
    nextTerminalDispatched,
    nonce,
    terminalAdmission,
    terminalDispatched,
    transportEvents,
    writes,
  };
});

const resize = (
  control: NonNullable<NativeProcessHostConnection["terminalControl"]>,
  nativeOperationSequence = 2,
) =>
  control.resize({
    columns: 100,
    generation: 1,
    nativeOperationSequence,
    rows: 40,
    terminalId,
  });

const write = (
  control: NonNullable<NativeProcessHostConnection["terminalControl"]>,
  nativeOperationSequence = 2,
) => {
  const bytes = Buffer.of(0x61);
  return control.write({
    bytes,
    generation: 1,
    inputId: `input_${String(nativeOperationSequence)}`,
    inputSequence: nativeOperationSequence - 1,
    nativeOperationSequence,
    sha256: "ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb",
    terminalId,
  });
};

describe("native process-host terminal fence", () => {
  effectIt.effect(
    "acknowledges without fencing or leaking the operation permit",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fixture = yield* makeStartedTerminalConnection();
          const operation = yield* resize(fixture.control).pipe(
            Effect.forkChild({ startImmediately: true }),
          );
          yield* Deferred.await(fixture.terminalDispatched);
          yield* fixture.connection.acceptChunk(
            encodeProcessHostMessage(fixture.nonce, {
              body: {
                columns: 100,
                generation: 1,
                nativeOperationSequence: 2,
                operation: "resize",
                rows: 40,
                terminalId,
              },
              type: processHostMessageType.terminalAcknowledged,
            }),
          );
          expect(yield* Fiber.join(operation)).toMatchObject({
            nativeOperationSequence: 2,
            operation: "resize",
          });
          expect(yield* Ref.get(fixture.aborts)).toBe(0);
          expect(yield* Ref.get(fixture.closes)).toBe(0);
          expect(yield* fixture.terminalAdmission.takeIfAvailable(1)).toBe(
            true,
          );
        }),
      ),
  );

  effectIt.effect(
    "preserves the next pending operation when acknowledgement resumes it synchronously",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fixture = yield* makeStartedTerminalConnection();
          const operations = yield* resize(fixture.control).pipe(
            Effect.flatMap((first) =>
              resize(fixture.control, 3).pipe(
                Effect.map((second) => ({ first, second })),
              ),
            ),
            Effect.forkChild({ startImmediately: true }),
          );
          yield* Deferred.await(fixture.terminalDispatched);
          yield* fixture.connection.acceptChunk(
            encodeProcessHostMessage(fixture.nonce, {
              body: {
                columns: 100,
                generation: 1,
                nativeOperationSequence: 2,
                operation: "resize",
                rows: 40,
                terminalId,
              },
              type: processHostMessageType.terminalAcknowledged,
            }),
          );
          yield* Deferred.await(fixture.nextTerminalDispatched);
          yield* fixture.connection.acceptChunk(
            encodeProcessHostMessage(fixture.nonce, {
              body: {
                columns: 100,
                generation: 1,
                nativeOperationSequence: 3,
                operation: "resize",
                rows: 40,
                terminalId,
              },
              type: processHostMessageType.terminalAcknowledged,
            }),
          );
          expect(yield* Fiber.join(operations)).toMatchObject({
            first: { nativeOperationSequence: 2 },
            second: { nativeOperationSequence: 3 },
          });
          expect(yield* fixture.terminalAdmission.takeIfAvailable(1)).toBe(
            true,
          );
        }),
      ),
  );

  effectIt.effect(
    "settles one supervised fence when interruption originates inside onInterrupt",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fixture = yield* makeStartedTerminalConnection();
          const operation = yield* resize(fixture.control).pipe(
            Effect.forkChild({ startImmediately: true }),
          );
          yield* Deferred.await(fixture.terminalDispatched);
          expect(yield* Ref.get(fixture.writes)).toHaveLength(3);
          expect(yield* fixture.terminalAdmission.takeIfAvailable(1)).toBe(
            false,
          );
          const interruption = yield* Fiber.interrupt(operation).pipe(
            Effect.forkChild({ startImmediately: true }),
          );
          yield* Deferred.await(fixture.closed);
          expect(yield* Ref.get(fixture.closes)).toBe(1);
          expect({
            aborts: yield* Ref.get(fixture.aborts),
            permitAvailable:
              yield* fixture.terminalAdmission.takeIfAvailable(1),
          }).toEqual({ aborts: 0, permitAvailable: false });
          yield* TestClock.adjust(
            processResourcePolicy.terminalCloseAcknowledgementDeadline,
          );
          yield* Fiber.join(interruption);
          const later = yield* Effect.result(resize(fixture.control, 3));
          const permitReleased =
            yield* fixture.terminalAdmission.takeIfAvailable(1);
          return {
            aborts: yield* Ref.get(fixture.aborts),
            closes: yield* Ref.get(fixture.closes),
            later,
            permitReleased,
          };
        }),
      ).pipe(
        Effect.tap((result) =>
          Effect.sync(() => {
            expect(result.aborts).toBe(1);
            expect(result.closes).toBe(1);
            expect(result.permitReleased).toBe(true);
            expect(result.later).toMatchObject({
              _tag: "Failure",
              failure: { code: "outcome_unknown", retryable: false },
            });
          }),
        ),
      ),
  );

  effectIt.effect(
    "does not over-credit input admission after repeated denied writes",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fixture = yield* makeStartedTerminalConnection();
          const capacity = request.streamLimits.maximumPendingInputBytes;
          expect(yield* fixture.inputAdmission.take(capacity)).toBe(capacity);
          expect(yield* Effect.result(write(fixture.control))).toMatchObject({
            _tag: "Failure",
            failure: { code: "saturated" },
          });
          expect(yield* Effect.result(write(fixture.control))).toMatchObject({
            _tag: "Failure",
            failure: { code: "saturated" },
          });
          expect(yield* fixture.inputAdmission.takeIfAvailable(1)).toBe(false);
          expect(yield* fixture.inputAdmission.release(capacity)).toBe(
            capacity,
          );
          expect(yield* fixture.inputAdmission.takeIfAvailable(capacity)).toBe(
            true,
          );
          expect(yield* fixture.inputAdmission.takeIfAvailable(1)).toBe(false);
        }),
      ),
  );

  effectIt.effect(
    "releases only admitted input bytes after interrupted settlement",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fixture = yield* makeStartedTerminalConnection();
          const capacity = request.streamLimits.maximumPendingInputBytes;
          const operation = yield* write(fixture.control).pipe(
            Effect.forkChild({ startImmediately: true }),
          );
          yield* Deferred.await(fixture.terminalDispatched);
          expect(
            yield* fixture.inputAdmission.takeIfAvailable(capacity - 1),
          ).toBe(true);
          const interruption = yield* Fiber.interrupt(operation).pipe(
            Effect.forkChild({ startImmediately: true }),
          );
          yield* Deferred.await(fixture.closed);
          expect(yield* fixture.inputAdmission.takeIfAvailable(1)).toBe(false);
          yield* TestClock.adjust(
            processResourcePolicy.terminalCloseAcknowledgementDeadline,
          );
          yield* Fiber.join(interruption);
          expect(yield* fixture.inputAdmission.takeIfAvailable(1)).toBe(true);
        }),
      ),
  );

  effectIt.effect(
    "settles once when the acknowledgement deadline and caller interruption overlap",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fixture = yield* makeStartedTerminalConnection();
          const operation = yield* resize(fixture.control).pipe(
            Effect.forkChild({ startImmediately: true }),
          );
          yield* Deferred.await(fixture.terminalDispatched);
          expect(yield* Ref.get(fixture.writes)).toHaveLength(3);
          const overlap = yield* Effect.all(
            [
              TestClock.adjust(
                processResourcePolicy.terminalAcknowledgementDeadline,
              ),
              Fiber.interrupt(operation),
            ],
            { concurrency: "unbounded", discard: true },
          ).pipe(Effect.forkChild({ startImmediately: true }));
          yield* Deferred.await(fixture.closed);
          expect(yield* Ref.get(fixture.closes)).toBe(1);
          yield* TestClock.adjust(
            processResourcePolicy.terminalCloseAcknowledgementDeadline,
          );
          yield* Fiber.join(overlap);
          expect(yield* Ref.get(fixture.aborts)).toBe(1);
          expect(yield* Ref.get(fixture.closes)).toBe(1);
        }),
      ),
  );

  effectIt.effect(
    "settles fail-closed when the supervising FiberSet is already closed",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fiberScope = yield* Scope.make();
          const fibers = yield* FiberSet.make().pipe(Scope.provide(fiberScope));
          const fixture = yield* makeStartedTerminalConnection(fibers);
          const operation = yield* resize(fixture.control).pipe(
            Effect.forkChild({ startImmediately: true }),
          );
          yield* Deferred.await(fixture.terminalDispatched);
          expect(yield* Ref.get(fixture.writes)).toHaveLength(3);
          yield* Scope.close(fiberScope, Exit.succeed(true));
          yield* Fiber.interrupt(operation);
          expect(yield* Ref.get(fixture.aborts)).toBe(1);
          expect(yield* Ref.get(fixture.closes)).toBe(0);
          expect(yield* fixture.terminalAdmission.takeIfAvailable(1)).toBe(
            true,
          );
          expect(
            yield* Effect.result(resize(fixture.control, 3)),
          ).toMatchObject({
            _tag: "Failure",
            failure: { code: "outcome_unknown", retryable: false },
          });
        }),
      ),
  );

  effectIt.effect(
    "settles fail-closed when the supervising FiberSet interrupts an active fence",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fibers = yield* FiberSet.make();
          const fixture = yield* makeStartedTerminalConnection(fibers);
          const operation = yield* resize(fixture.control).pipe(
            Effect.forkChild({ startImmediately: true }),
          );
          yield* Deferred.await(fixture.terminalDispatched);
          const interruption = yield* Fiber.interrupt(operation).pipe(
            Effect.forkChild({ startImmediately: true }),
          );
          yield* Deferred.await(fixture.closed);
          expect(yield* Ref.get(fixture.closes)).toBe(1);
          expect(yield* Ref.get(fixture.aborts)).toBe(0);
          yield* FiberSet.clear(fibers);
          yield* Fiber.join(interruption);
          expect(yield* Ref.get(fixture.aborts)).toBe(1);
          expect(yield* fixture.terminalAdmission.takeIfAvailable(1)).toBe(
            true,
          );
          expect(
            yield* Effect.result(resize(fixture.control, 3)),
          ).toMatchObject({
            _tag: "Failure",
            failure: { code: "outcome_unknown", retryable: false },
          });
        }),
      ),
  );

  effectIt.effect(
    "settles one fence when connection scope cleanup overlaps an operation",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fixture = yield* makeStartedTerminalConnection();
          const operation = yield* resize(fixture.control).pipe(
            Effect.forkChild({ startImmediately: true }),
          );
          yield* Deferred.await(fixture.terminalDispatched);
          const cleanup = yield* fixture.connection.scopeCleanup.pipe(
            Effect.forkChild({ startImmediately: true }),
          );
          yield* Deferred.await(fixture.closed);
          expect(yield* fixture.terminalAdmission.takeIfAvailable(1)).toBe(
            false,
          );
          yield* TestClock.adjust(
            processResourcePolicy.terminalCloseAcknowledgementDeadline,
          );
          yield* Fiber.join(cleanup);
          expect(yield* Effect.result(Fiber.join(operation))).toMatchObject({
            _tag: "Failure",
          });
          expect(yield* Ref.get(fixture.aborts)).toBe(1);
          expect(yield* Ref.get(fixture.closes)).toBe(1);
          expect(yield* fixture.terminalAdmission.takeIfAvailable(1)).toBe(
            true,
          );
        }),
      ),
  );

  effectIt.effect("has no lease handle until the helper holds a lease", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const plain = yield* makeStartedTerminalConnection();
        expect(plain.connection.lease).toBeUndefined();
        const leased = yield* makeStartedTerminalConnection(undefined, {
          keep: Effect.void,
          lease: { milliseconds: 60_000, token: Buffer.alloc(32, 1) },
        });
        expect(leased.connection.lease?.nonce).toEqual(leased.nonce);
      }),
    ),
  );

  effectIt.effect(
    "leaves a kept helper running when the scope closes, without waiting for cleanup",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const kept = yield* Ref.make(0);
          const fixture = yield* makeStartedTerminalConnection(undefined, {
            keep: Ref.update(kept, (count) => count + 1),
            lease: { milliseconds: 60_000, token: Buffer.alloc(32, 1) },
          });
          const handle = fixture.connection.lease;
          if (handle === undefined) return yield* Effect.die("missing lease");
          yield* handle.keep;
          yield* fixture.connection.scopeCleanup;
          expect(yield* Ref.get(kept)).toBe(1);
          expect(yield* Ref.get(fixture.closes)).toBe(1);
          expect(yield* Ref.get(fixture.aborts)).toBe(0);
        }),
      ),
  );

  effectIt.effect(
    "still aborts a helper whose lease was never kept when the scope closes",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const kept = yield* Ref.make(0);
          const fixture = yield* makeStartedTerminalConnection(undefined, {
            keep: Ref.update(kept, (count) => count + 1),
            lease: { milliseconds: 60_000, token: Buffer.alloc(32, 1) },
          });
          const cleanup = yield* fixture.connection.scopeCleanup.pipe(
            Effect.forkChild({ startImmediately: true }),
          );
          yield* Deferred.await(fixture.closed);
          yield* TestClock.adjust(
            processResourcePolicy.terminalCloseAcknowledgementDeadline,
          );
          yield* Fiber.join(cleanup);
          expect(yield* Ref.get(kept)).toBe(0);
          expect(yield* Ref.get(fixture.aborts)).toBe(1);
        }),
      ),
  );
});

/** What a process manager does: it wakes on the exit and the cleanup, then closes the scope that runs the reader. */
const stopReaderOnExit = (
  connection: NativeProcessHostConnection,
  reader: Fiber.Fiber<void>,
): Effect.Effect<void> =>
  Effect.result(connection.exit).pipe(
    Effect.andThen(Effect.result(connection.cleanup)),
    Effect.andThen(Fiber.interrupt(reader)),
    Effect.asVoid,
  );

describe("native process-host connection whose helper vanished", () => {
  effectIt.live(
    "fails its output even when the holder that wakes on the exit stops the reader at once",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fixture = yield* makeStartedTerminalConnection();
          const { connection, helperGone } = fixture;
          const reader = yield* Effect.forkChild(connection.runReader);
          const holder = yield* stopReaderOnExit(connection, reader).pipe(
            Effect.forkChild({ startImmediately: true }),
          );
          yield* Deferred.succeed(helperGone, true);
          yield* Fiber.join(holder);
          const output = yield* Stream.runDrain(connection.standardOutput).pipe(
            Effect.flip,
            Effect.timeoutOption("2 seconds"),
          );

          expect(Option.map(output, (error) => error.code)).toEqual(
            Option.some("frame_invalid"),
          );
          expect(yield* connection.exit).toEqual({
            reason: "host_protocol_failed",
            state: "failed",
          });
        }),
      ),
  );
});

const { interactiveTerminal: _terminal, ...terminalRequest } = request;
const processRequest: RegisteredProcessResourceLaunchRequest = {
  ...terminalRequest,
  arguments_: [],
  executable: "/bin/cat",
  owner: { commandId: "command_input_frames", kind: "git-inspection" },
  selectedTier: "vouched_runtime",
  streamLimits: {
    maximumDataChunkBytes: 16 * 1024,
    maximumPendingInputBytes: 64 * 1024,
    maximumPendingOutputBytes: 256 * 1024,
  },
};

const makeStartedProcessConnection = Effect.fnUntraced(function* (
  streamLimits: RegisteredProcessResourceLaunchRequest["streamLimits"] = processRequest.streamLimits,
) {
  const launchRequest = { ...processRequest, streamLimits };
  const writes = yield* Ref.make<readonly Buffer[]>([]);
  const nonce = Buffer.alloc(PROCESS_HOST_NONCE_BYTES, 91);
  const connection = yield* NativeProcessHostConnection.make({
    fibers: yield* FiberSet.make(),
    inputAdmission: yield* Semaphore.make(
      streamLimits.maximumPendingInputBytes,
    ),
    nonce,
    output: yield* makeNativeProcessHostOutput(
      streamLimits.maximumPendingOutputBytes,
    ),
    protocolAdmission: yield* Semaphore.make(1),
    releaseAdmission: Effect.void,
    request: launchRequest,
    serializedInbound: false,
    terminalAdmission: yield* Semaphore.make(1),
    transport: {
      abortHelper: Effect.void,
      closeInput: Effect.void,
      exit: Effect.never,
      read: Stream.never,
      write: (bytes) =>
        Effect.yieldNow.pipe(
          Effect.andThen(
            Ref.update(writes, (frames) => [...frames, Buffer.from(bytes)]),
          ),
        ),
    },
  });
  yield* connection.launch({
    body: {
      ...launchRequest,
      environment: { ["LANG"]: "C" },
      targetTriple: "darwin-arm64",
    },
    type: processHostMessageType.launch,
  });
  const [launchFrame] = yield* Ref.get(writes);
  if (launchFrame === undefined) return yield* Effect.die("missing launch");
  yield* connection.acceptChunk(
    encodeProcessHostMessage(nonce, {
      body: {
        capabilityBitmap: 1n << 3n,
        receipt: makeProcessHostPreparedReceipt(
          nonce,
          launchFrame.subarray(PROCESS_HOST_FRAME_HEADER_BYTES),
        ),
        selectedTier: "vouched_runtime",
        targetTriple: "darwin-arm64",
      },
      type: processHostMessageType.prepared,
    }),
  );
  yield* connection.sendStart;
  yield* connection.acceptChunk(
    encodeProcessHostMessage(nonce, {
      body: { monotonicTimeNanoseconds: 1n },
      type: processHostMessageType.started,
    }),
  );
  const input = connection.standardInput;
  if (input === undefined) return yield* Effect.die("missing input");
  return { input, writes };
});

const sentInput = (frames: readonly Buffer[]): readonly Buffer[] =>
  frames.flatMap((frame) => {
    const { message } = decodeProcessHostMessage(frame);
    return message.type === processHostMessageType.stdinData
      ? [Buffer.from(message.body)]
      : [];
  });

/** Bytes that differ along the write, so a lost, repeated or moved slice shows. */
const patterned = (length: number): Buffer =>
  Buffer.from(Array.from({ length }, (_, index) => (index * 31 + 7) % 251));

/** A pending-input budget smaller than a data frame, as the contract allows. */
const narrowInputLimits = {
  ...processRequest.streamLimits,
  maximumPendingInputBytes: 8 * 1024,
};

describe("native process-host standard input", () => {
  effectIt.effect(
    "frames a write to fit a pending-input budget smaller than a data frame",
    () =>
      Effect.scoped(
        Effect.forEach(
          [
            [1, [1]],
            [8192, [8192]],
            [8193, [8192, 1]],
            [16_385, [8192, 8192, 1]],
          ] as const,
          ([length, frameLengths]) =>
            Effect.gen(function* () {
              const { input, writes } =
                yield* makeStartedProcessConnection(narrowInputLimits);
              const bytes = patterned(length);

              yield* input.write(bytes);

              const frames = sentInput(yield* Ref.get(writes));
              expect(frames.map((frame) => frame.byteLength)).toEqual(
                frameLengths,
              );
              expect(Buffer.concat(frames).equals(bytes)).toBe(true);
            }),
          { discard: true },
        ),
      ),
  );

  effectIt.effect(
    "takes a write of any length and sends it in frames the host accepts, one write's frames together",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { input, writes } = yield* makeStartedProcessConnection();
          const first = Buffer.alloc(40 * 1024, 0x61);
          const second = Buffer.alloc(40 * 1024, 0x62);

          yield* Effect.all([input.write(first), input.write(second)], {
            concurrency: "unbounded",
          });

          const frames = sentInput(yield* Ref.get(writes));
          expect(
            frames.every(
              (frame) =>
                frame.byteLength <=
                processRequest.streamLimits.maximumDataChunkBytes,
            ),
          ).toBe(true);
          const sent = Buffer.concat(frames).toString("latin1");
          expect([
            `${"a".repeat(40 * 1024)}${"b".repeat(40 * 1024)}`,
            `${"b".repeat(40 * 1024)}${"a".repeat(40 * 1024)}`,
          ]).toContain(sent);
        }),
      ),
  );

  effectIt.effect(
    "takes an empty write without a frame and still delivers the next write",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { input, writes } = yield* makeStartedProcessConnection();

          yield* input.write(new Uint8Array(0));
          expect(sentInput(yield* Ref.get(writes))).toEqual([]);

          yield* input.write(Buffer.from("after-empty\n"));
          expect(
            sentInput(yield* Ref.get(writes)).map((frame) =>
              frame.toString("utf8"),
            ),
          ).toEqual(["after-empty\n"]);
        }),
      ),
  );
});

/**
 * A Darwin tree in a known-descendant tier, as a Codex read runs: the helper
 * proves its cleanup with `cooperative_known_descendants_absent`. Aborting
 * the helper ends its output, as killing the real helper does, so the reader
 * then fails every outcome that has not arrived.
 */
/**
 * `outputEndsOnAbort: false` keeps the helper's output open after the Node
 * aborts it, as when the OS delivers its EOF after the reader has ended;
 * `blockWritesAfterStart` holds every frame the Node writes once started;
 * `blockCloseInput` never finishes closing the helper's input.
 */
type DarwinConnectionOptions = {
  readonly blockCloseInput?: boolean;
  readonly blockWritesAfterStart?: boolean;
  readonly outputEndsOnAbort?: boolean;
};

const makeStartedDarwinConnection = Effect.fnUntraced(function* (
  options: DarwinConnectionOptions = {},
) {
  const launchRequest: RegisteredProcessResourceLaunchRequest = {
    ...processRequest,
    owner: { commandId: "discovery.codex", kind: "git-inspection" },
    selectedTier: "cooperative_multi_pgid",
  };
  const aborts = yield* Ref.make(0);
  const releases = yield* Ref.make(0);
  const closed = yield* Deferred.make<true>();
  const helperGone = yield* Deferred.make<true>();
  const writes = yield* Ref.make<readonly Buffer[]>([]);
  const started = yield* Deferred.make<true>();
  const nonce = Buffer.alloc(PROCESS_HOST_NONCE_BYTES, 92);
  const connection = yield* NativeProcessHostConnection.make({
    fibers: yield* FiberSet.make(),
    inputAdmission: yield* Semaphore.make(
      launchRequest.streamLimits.maximumPendingInputBytes,
    ),
    nonce,
    output: yield* makeNativeProcessHostOutput(
      launchRequest.streamLimits.maximumPendingOutputBytes,
    ),
    protocolAdmission: yield* Semaphore.make(1),
    releaseAdmission: Ref.update(releases, (count) => count + 1),
    request: launchRequest,
    serializedInbound: false,
    terminalAdmission: yield* Semaphore.make(1),
    transport: {
      abortHelper: Ref.update(aborts, (count) => count + 1).pipe(
        Effect.andThen(
          options.outputEndsOnAbort === false
            ? Effect.void
            : Deferred.succeed(helperGone, true),
        ),
        Effect.asVoid,
      ),
      closeInput:
        options.blockCloseInput === true
          ? Effect.never
          : Deferred.succeed(closed, true).pipe(Effect.asVoid),
      exit: Effect.never,
      read: Stream.fromEffectDrain(Deferred.await(helperGone)),
      write: (bytes) =>
        Effect.gen(function* () {
          if (
            options.blockWritesAfterStart === true &&
            (yield* Deferred.isDone(started))
          ) {
            return yield* Effect.never;
          }
          yield* Ref.update(writes, (frames) => [
            ...frames,
            Buffer.from(bytes),
          ]);
        }),
    },
  });
  yield* connection.launch({
    body: {
      ...launchRequest,
      environment: { ["LANG"]: "C" },
      targetTriple: "darwin-arm64",
    },
    type: processHostMessageType.launch,
  });
  const [launchFrame] = yield* Ref.get(writes);
  if (launchFrame === undefined) return yield* Effect.die("missing launch");
  yield* connection.acceptChunk(
    encodeProcessHostMessage(nonce, {
      body: {
        capabilityBitmap: 1n << 3n,
        receipt: makeProcessHostPreparedReceipt(
          nonce,
          launchFrame.subarray(PROCESS_HOST_FRAME_HEADER_BYTES),
        ),
        selectedTier: "cooperative_multi_pgid",
        targetTriple: "darwin-arm64",
      },
      type: processHostMessageType.prepared,
    }),
  );
  yield* connection.sendStart;
  yield* connection.acceptChunk(
    encodeProcessHostMessage(nonce, {
      body: { monotonicTimeNanoseconds: 1n },
      type: processHostMessageType.started,
    }),
  );
  yield* Deferred.succeed(started, true);
  const reader = yield* Effect.forkChild(connection.runReader);
  return { aborts, closed, connection, helperGone, nonce, reader, releases };
});

type DarwinConnection = Effect.Success<
  ReturnType<typeof makeStartedDarwinConnection>
>;

/** How the helper answers a stop, `afterMilliseconds` after it. */
type HelperAnswer =
  | {
      readonly kind: "contained";
      readonly proof:
        "cleanup_unknown" | "cooperative_known_descendants_absent";
    }
  | { readonly kind: "containment_lost"; readonly proof: "cleanup_unknown" }
  | { readonly kind: "helper_lost" }
  | { readonly kind: "silent" };

const knownDescendantsAbsent = {
  kind: "contained",
  proof: "cooperative_known_descendants_absent",
} as const;

const frame = (fixture: DarwinConnection, message: ProcessHostMessage) =>
  fixture.connection.acceptChunk(
    encodeProcessHostMessage(fixture.nonce, message),
  );

/** The target's exit, killed, or the helper's report that it lost the tree. */
const terminalFrame = (fixture: DarwinConnection, answer: HelperAnswer) =>
  frame(
    fixture,
    answer.kind === "containment_lost"
      ? {
          body: {
            code: "internal",
            diagnostic: "containment_lost",
            phase: "cleanup",
          },
          type: processHostMessageType.failed,
        }
      : {
          body: { code: JSON.parse("null") as null, signal: "sigkill" },
          type: processHostMessageType.exit,
        },
  );

/** A helper the Node already killed sends nothing more: its output has ended. */
const answer = Effect.fnUntraced(function* (
  fixture: DarwinConnection,
  reply: HelperAnswer,
) {
  if (yield* Deferred.isDone(fixture.helperGone)) return;
  if (reply.kind === "helper_lost") {
    yield* Deferred.succeed(fixture.helperGone, true);
    return;
  }
  if (reply.kind === "silent") return;
  yield* Effect.ignore(
    frame(fixture, { body: reply.proof, type: processHostMessageType.cleanup }),
  );
});

/**
 * Stops the tree (`stop`: the scope of a read closing at its deadline, or a
 * manual stop), then the helper answers after `afterMilliseconds`.
 */
const stopThenAnswer = (
  stop: (connection: NativeProcessHostConnection) => Effect.Effect<unknown>,
  afterMilliseconds: number,
  reply: HelperAnswer,
) =>
  Effect.gen(function* () {
    const fixture = yield* makeStartedDarwinConnection();
    const stopping = yield* stop(fixture.connection).pipe(
      Effect.forkChild({ startImmediately: true }),
    );
    yield* Effect.yieldNow;
    yield* terminalFrame(fixture, reply);
    yield* TestClock.adjust(afterMilliseconds);
    const before = {
      aborts: yield* Ref.get(fixture.aborts),
      releases: yield* Ref.get(fixture.releases),
    };
    yield* answer(fixture, reply);
    yield* TestClock.adjust(processResourcePolicy.hostCleanupWaitMilliseconds);
    yield* Fiber.join(stopping);
    return {
      before,
      cleanup: yield* Effect.result(fixture.connection.cleanup),
      releases: yield* Ref.get(fixture.releases),
    };
  });

/** How the tree's cleanup has settled so far, without waiting for it. */
const cleanupNow = (fixture: {
  readonly connection: NativeProcessHostConnection;
}) =>
  Effect.raceFirst(
    Effect.result(fixture.connection.cleanup).pipe(
      Effect.map((result) => result._tag),
    ),
    Effect.yieldNow.pipe(Effect.as("Pending" as const)),
  );

const scopeClose = (connection: NativeProcessHostConnection) =>
  connection.scopeCleanup;
const manualStop = (connection: NativeProcessHostConnection) =>
  Effect.result(connection.terminate);

const settledClean = {
  before: { aborts: 0, releases: 0 },
  cleanup: {
    _tag: "Success",
    success: { proof: "cooperative_known_descendants_absent", state: "clean" },
  },
  releases: 1,
};

/** A fenced tree: no clean proof reached the Node, and it kept the tree's admission. */
const expectFenced = (
  result: Effect.Success<ReturnType<typeof stopThenAnswer>>,
) => {
  expect(result.releases).toBe(0);
  expect(
    result.cleanup._tag === "Success" &&
      result.cleanup.success.state === "clean",
  ).toBe(false);
};

describe("native process-host scope cleanup of a Darwin known-descendant tree", () => {
  effectIt.effect.each([
    { afterMilliseconds: 1500, name: "the scope closes", stop: scopeClose },
    { afterMilliseconds: 2500, name: "the scope closes", stop: scopeClose },
    { afterMilliseconds: 2500, name: "a manual stop", stop: manualStop },
  ])(
    "settles clean, keeping admission until the proof, when $name and the proof comes at $afterMilliseconds ms",
    ({ afterMilliseconds, stop }) =>
      Effect.scoped(
        Effect.gen(function* () {
          expect(
            yield* stopThenAnswer(
              stop,
              afterMilliseconds,
              knownDescendantsAbsent,
            ),
          ).toMatchObject(settledClean);
        }),
      ),
  );

  effectIt.effect.each([
    {
      afterMilliseconds: 2500,
      name: "the helper kept the tree but proves nothing",
      reply: { kind: "contained", proof: "cleanup_unknown" } as const,
    },
    {
      afterMilliseconds: 2500,
      name: "the helper reports lost containment",
      reply: { kind: "containment_lost", proof: "cleanup_unknown" } as const,
    },
    {
      afterMilliseconds: 0,
      name: "no proof ever comes",
      reply: { kind: "silent" } as const,
    },
    {
      afterMilliseconds:
        processResourcePolicy.hostCleanupWaitMilliseconds + 100,
      name: "the proof comes after the wait",
      reply: knownDescendantsAbsent,
    },
    {
      afterMilliseconds: 1000,
      name: "the helper is lost before a proof",
      reply: { kind: "helper_lost" } as const,
    },
  ])("fences the tree when $name", ({ afterMilliseconds, reply }) =>
    Effect.scoped(
      Effect.gen(function* () {
        expectFenced(
          yield* stopThenAnswer(scopeClose, afterMilliseconds, reply),
        );
      }),
    ),
  );

  effectIt.effect("aborts a silent helper once the wait ends, not before", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fixture = yield* makeStartedDarwinConnection();
        const stopping = yield* fixture.connection.scopeCleanup.pipe(
          Effect.forkChild({ startImmediately: true }),
        );
        yield* Deferred.await(fixture.closed);
        yield* TestClock.adjust(
          processResourcePolicy.hostCleanupWaitMilliseconds - 1,
        );
        expect(yield* Ref.get(fixture.aborts)).toBe(0);
        yield* TestClock.adjust(1);
        yield* Fiber.join(stopping);
        expect(yield* Ref.get(fixture.aborts)).toBeGreaterThan(0);
      }),
    ),
  );

  effectIt.effect(
    "ends a stop that a shorter outer deadline interrupts within the one wait",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fixture = yield* makeStartedDarwinConnection();
          const finished = yield* Deferred.make<true>();
          // A caller's own 2 s deadline around a stop whose scope then
          // closes, uninterruptibly, as the process adapter closes it.
          const stopping = yield* fixture.connection.terminate.pipe(
            Effect.onExit(() => fixture.connection.scopeCleanup),
            Effect.timeoutOption(2000),
            Effect.andThen(Deferred.succeed(finished, true)),
            Effect.forkChild({ startImmediately: true }),
          );
          const observe = Effect.all({
            aborts: Ref.get(fixture.aborts),
            finished: Deferred.isDone(finished),
          });
          yield* TestClock.adjust(
            processResourcePolicy.hostCleanupWaitMilliseconds - 1,
          );
          const beforeWaitEnds = yield* observe;
          yield* TestClock.adjust(1);
          const whenWaitEnds = yield* observe;
          // A second, fresh wait would end here instead.
          yield* TestClock.adjust(2000);
          yield* Fiber.join(stopping);
          // The baseline: a plain scope close of a silent helper.
          const plain = yield* makeStartedDarwinConnection();
          const closing = yield* plain.connection.scopeCleanup.pipe(
            Effect.forkChild({ startImmediately: true }),
          );
          yield* TestClock.adjust(
            processResourcePolicy.hostCleanupWaitMilliseconds,
          );
          yield* Fiber.join(closing);
          const plainCloseAborts = yield* Ref.get(plain.aborts);
          expect(plainCloseAborts).toBeGreaterThan(0);
          expect({
            beforeWaitEnds,
            cleanup: (yield* Effect.result(fixture.connection.cleanup))._tag,
            releases: yield* Ref.get(fixture.releases),
            whenWaitEnds,
          }).toEqual({
            beforeWaitEnds: { aborts: 0, finished: false },
            cleanup: "Failure",
            releases: 0,
            // The interrupted stop aborts the helper no more than a plain
            // scope close does.
            whenWaitEnds: { aborts: plainCloseAborts, finished: true },
          });
        }),
      ),
  );

  effectIt.effect(
    "settles a silent helper's outcomes when the wait ends, though its output ends only after the reader is gone",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fixture = yield* makeStartedDarwinConnection({
            outputEndsOnAbort: false,
          });
          const settled = yield* Deferred.make<true>();
          yield* Effect.all([
            fixture.connection.exit,
            Effect.result(fixture.connection.cleanup),
          ]).pipe(
            Effect.andThen(Deferred.succeed(settled, true)),
            Effect.forkChild({ startImmediately: true }),
          );
          // As the process adapter closes the scope: the scope close, then
          // the reader's interruption.
          const closing = yield* fixture.connection.scopeCleanup.pipe(
            Effect.andThen(Fiber.interrupt(fixture.reader)),
            Effect.forkChild({ startImmediately: true }),
          );
          yield* TestClock.adjust(
            processResourcePolicy.hostCleanupWaitMilliseconds,
          );
          yield* Fiber.join(closing);
          yield* Effect.yieldNow;
          expect({
            cleanup: yield* cleanupNow(fixture),
            releases: yield* Ref.get(fixture.releases),
            settled: yield* Deferred.isDone(settled),
          }).toEqual({ cleanup: "Failure", releases: 0, settled: true });
        }),
      ),
  );

  effectIt.effect(
    "keeps a tree fenced when a clean proof arrives after the wait ended",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fixture = yield* makeStartedDarwinConnection({
            outputEndsOnAbort: false,
          });
          const closing = yield* fixture.connection.scopeCleanup.pipe(
            Effect.forkChild({ startImmediately: true }),
          );
          yield* Effect.yieldNow;
          yield* terminalFrame(fixture, { kind: "silent" });
          yield* TestClock.adjust(
            processResourcePolicy.hostCleanupWaitMilliseconds,
          );
          yield* Fiber.join(closing);
          yield* Effect.ignore(
            frame(fixture, {
              body: "cooperative_known_descendants_absent",
              type: processHostMessageType.cleanup,
            }),
          );
          expect({
            cleanup: yield* cleanupNow(fixture),
            releases: yield* Ref.get(fixture.releases),
          }).toEqual({ cleanup: "Failure", releases: 0 });
        }),
      ),
  );

  const blockedClose: DarwinConnectionOptions = {
    blockCloseInput: true,
    outputEndsOnAbort: false,
  };
  effectIt.effect(
    "lets a Terminal's fence close its input before a stop that got no proof aborts the helper",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          // An adopted Terminal's input close sends the helper its fallback
          // stop; aborting first would detach it before the stop arrives.
          const fixture = yield* makeStartedTerminalConnection();
          const stopping = yield* Effect.result(
            fixture.connection.terminate,
          ).pipe(Effect.forkChild({ startImmediately: true }));
          yield* TestClock.adjust(
            processResourcePolicy.hostCleanupWaitMilliseconds,
          );
          yield* Fiber.join(stopping);
          expect({
            cleanup: yield* cleanupNow(fixture),
            transport: yield* Ref.get(fixture.transportEvents),
          }).toEqual({ cleanup: "Failure", transport: ["close", "abort"] });
        }),
      ),
  );

  effectIt.effect.each([
    {
      end: scopeClose,
      name: "scope close whose frames never leave",
      options: { blockWritesAfterStart: true },
    },
    {
      end: scopeClose,
      name: "scope close whose input never closes",
      options: blockedClose,
    },
    {
      end: manualStop,
      name: "manual stop whose input never closes",
      options: blockedClose,
    },
  ])("ends a $name within the one wait", ({ end, options }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const fixture = yield* makeStartedDarwinConnection(options);
        const finished = yield* Deferred.make<true>();
        yield* end(fixture.connection).pipe(
          Effect.andThen(Deferred.succeed(finished, true)),
          Effect.forkChild({ startImmediately: true }),
        );
        yield* TestClock.adjust(
          processResourcePolicy.hostCleanupWaitMilliseconds,
        );
        yield* Effect.yieldNow;
        expect({
          aborted: (yield* Ref.get(fixture.aborts)) > 0,
          cleanup: yield* cleanupNow(fixture),
          finished: yield* Deferred.isDone(finished),
          releases: yield* Ref.get(fixture.releases),
        }).toEqual({
          aborted: true,
          cleanup: "Failure",
          finished: true,
          releases: 0,
        });
      }),
    ),
  );
});
