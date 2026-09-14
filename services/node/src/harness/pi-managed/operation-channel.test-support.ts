import { type Cause, Deferred, Effect, Queue, Stream } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors.js";
import type {
  ManagedOrdinaryProcess,
  ProcessResourceManagerService,
} from "../../runtime/process/resource/contract.js";
import { processResourceManagerAuthorizedSpawn } from "../../runtime/process/resource/internal-spawn.js";
import type { ResolvedManagedPiWorkerArtifact } from "../../runtime/process/resource/managed-pi-artifact.js";

const makeState = Effect.gen(function* () {
  return {
    cleanups: 0,
    exited: yield* Deferred.make<never, NodeRuntimeError>(),
    launches: 0,
    output: yield* Queue.bounded<Uint8Array, Cause.Done>(4),
    writeGate: undefined as Effect.Effect<void> | undefined,
    writes: yield* Queue.bounded<Uint8Array>(4),
  };
});
type State = Effect.Success<typeof makeState>;
const makeProcess = (state: State) =>
  ({
    control: "process",
    exit: Deferred.await(state.exited),
    standardError: Stream.empty,
    standardInput: {
      close: Effect.void,
      write: (bytes: Uint8Array) =>
        Effect.suspend(() => state.writeGate ?? Effect.void).pipe(
          Effect.andThen(Queue.offer(state.writes, Uint8Array.from(bytes))),
          Effect.asVoid,
        ),
    },
    standardOutput: Stream.fromQueue(state.output),
    terminate: Effect.sync(() => {
      state.cleanups += 1;
      return { proof: "cooperative_group_complete", state: "clean" } as const;
    }),
  }) as unknown as ManagedOrdinaryProcess;
const makeInput = (state: State) => ({
  artifact: {
    entryPath: "/fixture/worker.mjs",
    interpreterPath: "/fixture/node",
  } as ResolvedManagedPiWorkerArtifact,
  commandId: "command_1",
  manager: {
    [processResourceManagerAuthorizedSpawn]: () =>
      Effect.sync(() => {
        state.launches += 1;
        return makeProcess(state);
      }),
  } as unknown as ProcessResourceManagerService,
  sessionId: "session_1",
  workingDirectory: "/fixture/workspace",
  workspaceId: "workspace_1",
});

// Deterministic owned-process port, not native containment or a Pi provider.
export const operationChannelFixture = Effect.gen(function* () {
  const state = yield* makeState;
  return {
    cleanups: () => state.cleanups,
    endOutput: Queue.end(state.output),
    exit: Deferred.fail(
      state.exited,
      makeNodeRuntimeError("transport_failed", "Fixture process exited."),
    ),
    gateWrites: (gate: Effect.Effect<void>) =>
      Effect.sync(() => {
        state.writeGate = gate;
      }),
    hasExited: Deferred.isDone(state.exited),
    input: makeInput(state),
    launches: () => state.launches,
    nextWrite: Queue.take(state.writes),
    send: (value: unknown) =>
      Queue.offer(state.output, Buffer.from(`${JSON.stringify(value)}\n`)),
    sendBytes: (bytes: Uint8Array) => Queue.offer(state.output, bytes),
    writes: state.writes,
  };
});
