import { Deferred, Effect, Fiber, Ref, Stream } from "effect";
import { TestClock } from "effect/testing";
import { expect } from "vitest";

import {
  processResourcePolicy,
  type RegisteredProcessResourceLaunchRequest,
} from "../../contract/index.js";
import type { NativeProcessHostTransport } from "../bootstrap/index.js";
import { NativeProcessHostConnection } from "../connection/index.js";
import {
  encodeProcessHostMessage,
  PROCESS_HOST_NONCE_BYTES,
  type ProcessHostMessage,
  processHostMessageType,
} from "../protocol/index.js";

import {
  handshakeConnection,
  makeConnectionParts,
} from "./connection-handshake.js";
import { processRequest } from "./process-connection.js";

/**
 * `outputEndsOnAbort: false` keeps the helper's output open after the Node
 * aborts it, as when the OS delivers its EOF after the reader has ended;
 * `blockWritesAfterStart` holds every frame the Node writes once started;
 * `blockCloseInput` never finishes closing the helper's input.
 */
export type DarwinConnectionOptions = {
  readonly blockCloseInput?: boolean;
  readonly blockWritesAfterStart?: boolean;
  readonly outputEndsOnAbort?: boolean;
};

const darwinRequest: RegisteredProcessResourceLaunchRequest = {
  ...processRequest,
  owner: { commandId: "discovery.codex", kind: "git-inspection" },
  selectedTier: "cooperative_multi_pgid",
};

const makeDarwinProbe = Effect.fnUntraced(function* () {
  return {
    aborts: yield* Ref.make(0),
    closed: yield* Deferred.make<true>(),
    helperGone: yield* Deferred.make<true>(),
    releases: yield* Ref.make(0),
    started: yield* Deferred.make<true>(),
    writes: yield* Ref.make<readonly Buffer[]>([]),
  };
});

type DarwinProbe = Effect.Success<ReturnType<typeof makeDarwinProbe>>;

const darwinWrite =
  (probe: DarwinProbe, options: DarwinConnectionOptions) =>
  (bytes: Uint8Array) =>
    Effect.gen(function* () {
      if (
        options.blockWritesAfterStart === true &&
        (yield* Deferred.isDone(probe.started))
      ) {
        return yield* Effect.never;
      }
      yield* Ref.update(probe.writes, (frames) => [
        ...frames,
        Buffer.from(bytes),
      ]);
    });

const darwinTransport = (
  probe: DarwinProbe,
  options: DarwinConnectionOptions,
): NativeProcessHostTransport => ({
  abortHelper: Ref.update(probe.aborts, (count) => count + 1).pipe(
    Effect.andThen(
      options.outputEndsOnAbort === false
        ? Effect.void
        : Deferred.succeed(probe.helperGone, true),
    ),
    Effect.asVoid,
  ),
  closeInput:
    options.blockCloseInput === true
      ? Effect.never
      : Deferred.succeed(probe.closed, true).pipe(Effect.asVoid),
  exit: Effect.never,
  read: Stream.fromEffectDrain(Deferred.await(probe.helperGone)),
  write: darwinWrite(probe, options),
});

/**
 * A Darwin tree in a known-descendant tier, as a Codex read runs: the helper
 * proves its cleanup with `cooperative_known_descendants_absent`. Aborting
 * the helper ends its output, as killing the real helper does, so the reader
 * then fails every outcome that has not arrived.
 */
export const makeStartedDarwinConnection = Effect.fnUntraced(function* (
  options: DarwinConnectionOptions = {},
) {
  const probe = yield* makeDarwinProbe();
  const { aborts, closed, helperGone, releases, started, writes } = probe;
  const nonce = Buffer.alloc(PROCESS_HOST_NONCE_BYTES, 92);
  const connection = yield* NativeProcessHostConnection.make({
    ...(yield* makeConnectionParts(darwinRequest.streamLimits)),
    nonce,
    releaseAdmission: Ref.update(releases, (count) => count + 1),
    request: darwinRequest,
    serializedInbound: false,
    transport: darwinTransport(probe, options),
  });
  yield* handshakeConnection({
    connection,
    nonce,
    request: darwinRequest,
    writes,
  });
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

export const knownDescendantsAbsent = {
  kind: "contained",
  proof: "cooperative_known_descendants_absent",
} as const;

export const frame = (fixture: DarwinConnection, message: ProcessHostMessage) =>
  fixture.connection.acceptChunk(
    encodeProcessHostMessage(fixture.nonce, message),
  );

/** The target's exit, killed, or the helper's report that it lost the tree. */
export const terminalFrame = (
  fixture: DarwinConnection,
  answer: HelperAnswer,
) =>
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
export const stopThenAnswer = (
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
export const cleanupNow = (fixture: {
  readonly connection: NativeProcessHostConnection;
}) =>
  Effect.raceFirst(
    Effect.result(fixture.connection.cleanup).pipe(
      Effect.map((result) => result._tag),
    ),
    Effect.yieldNow.pipe(Effect.as("Pending" as const)),
  );

export const scopeClose = (connection: NativeProcessHostConnection) =>
  connection.scopeCleanup;
export const manualStop = (connection: NativeProcessHostConnection) =>
  Effect.result(connection.terminate);

export const settledClean = {
  before: { aborts: 0, releases: 0 },
  cleanup: {
    _tag: "Success",
    success: { proof: "cooperative_known_descendants_absent", state: "clean" },
  },
  releases: 1,
};

/** A fenced tree: no clean proof reached the Node, and it kept the tree's admission. */
export const expectFenced = (
  result: Effect.Success<ReturnType<typeof stopThenAnswer>>,
) => {
  expect(result.releases).toBe(0);
  expect(
    result.cleanup._tag === "Success" &&
      result.cleanup.success.state === "clean",
  ).toBe(false);
};
