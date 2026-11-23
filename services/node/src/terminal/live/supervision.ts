import { MAX_TERMINAL_CLOSE_WAIT_MS } from "@maiaos/protocol";
import {
  Deferred,
  Effect,
  Exit,
  FiberSet,
  Scope,
  Semaphore,
  Stream,
} from "effect";

import type { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import type { ManagedInteractiveTerminalProcess } from "../../runtime/process/resource/contract/index.js";

import {
  type ActiveTerminal,
  type LiveTerminalRuntimeState,
  signalLiveTerminalFatal,
} from "./runtime-state.js";

type SupervisionInput = {
  readonly entry: ActiveTerminal;
  readonly state: LiveTerminalRuntimeState;
  readonly terminalId: string;
};

type DrainInput = SupervisionInput & {
  readonly done: Deferred.Deferred<
    true,
    ReturnType<typeof makeNodeRuntimeError>
  >;
};

/** Output goes to the in-memory buffer, never to storage (D-175). */
const drainOutput = (input: DrainInput) =>
  Stream.runForEach(input.entry.process.standardOutput, (bytes) =>
    input.state.output.append({
      bytes,
      generation: input.entry.generation,
      terminalId: input.terminalId,
    }),
  ).pipe(
    Effect.matchEffect({
      onFailure: (error) =>
        Deferred.fail(input.done, error).pipe(
          Effect.andThen(
            signalLiveTerminalFatal(
              input.state,
              error,
              "The live Terminal output could not be read.",
            ),
          ),
          Effect.asVoid,
        ),
      onSuccess: () => Deferred.succeed(input.done, true).pipe(Effect.asVoid),
    }),
  );

const removeExactActive = (input: SupervisionInput): void => {
  if (
    input.state.active.get(input.terminalId)?.process === input.entry.process
  ) {
    input.state.active.delete(input.terminalId);
  }
};

const settleObservedExit = Effect.fn("LiveTerminal.settleObservedExit")(
  function* (input: DrainInput) {
    const exit = yield* input.entry.process.exit;
    yield* Deferred.await(input.done);
    // The helper proves cleanup after EXIT, once the tree is empty.
    const proof = yield* Effect.result(input.entry.process.cleanup);
    const cleanup =
      proof._tag === "Success" && proof.success.state === "clean"
        ? "known_identity_members_complete"
        : "unknown";
    const observedExit =
      exit.state === "exited"
        ? { code: exit.code, signal: exit.signal }
        : { failed: true as const };
    yield* input.state.database.recordLiveTerminalProcessSettlement({
      cleanup,
      exit: observedExit,
      generation: input.entry.generation,
      terminalId: input.terminalId,
    });
    yield* input.state.records?.remove(input.terminalId) ?? Effect.void;
    removeExactActive(input);
  },
);

const observeExit = (input: DrainInput) =>
  settleObservedExit(input).pipe(
    Effect.catch((error) =>
      signalLiveTerminalFatal(
        input.state,
        error,
        "The live Terminal process exit could not be settled.",
      ),
    ),
  );

/** A Terminal process and the generation the database holds for it. */
type SupervisedTerminal = {
  readonly generation: number;
  readonly process: ManagedInteractiveTerminalProcess;
  readonly terminalId: string;
};

export const superviseTerminalAtGeneration = Effect.fn(
  "LiveTerminal.superviseProcess",
)(function* (state: LiveTerminalRuntimeState, supervised: SupervisedTerminal) {
  const { generation, process: process_, terminalId } = supervised;
  const entry: ActiveTerminal = {
    generation,
    mutationAdmission: yield* Semaphore.make(1),
    process: process_,
  };
  yield* state.output.open(terminalId, entry.generation);
  const outputDone = yield* Deferred.make<
    true,
    ReturnType<typeof makeNodeRuntimeError>
  >();
  state.active.set(terminalId, entry);
  const input = { done: outputDone, entry, state, terminalId };
  yield* FiberSet.run(state.fibers, drainOutput(input));
  yield* FiberSet.run(state.fibers, observeExit(input));
});

/** A Terminal this Node launched starts at generation 1. */
export const superviseLiveTerminalProcess = (
  state: LiveTerminalRuntimeState,
  terminalId: string,
  process_: ManagedInteractiveTerminalProcess,
): ReturnType<typeof superviseTerminalAtGeneration> =>
  superviseTerminalAtGeneration(state, {
    generation: 1,
    process: process_,
    terminalId,
  });

/**
 * Leaves each Terminal that has a record to its helper, which keeps the tree
 * under its lease for a later Node, and counts them. A Terminal without a
 * record keeps nothing, so closing the scope ends its tree as before.
 */
const keepRecordedTerminals = (
  state: LiveTerminalRuntimeState,
): Effect.Effect<number> =>
  state.records === undefined
    ? Effect.succeed(0)
    : state.records.ids.pipe(
        Effect.flatMap((recorded) => {
          const recordedActive = [...state.active].filter(([terminalId]) =>
            recorded.includes(terminalId),
          );
          return Effect.forEach(
            recordedActive,
            ([, entry]) => entry.process.lease?.keep ?? Effect.void,
            { discard: true },
          ).pipe(Effect.as(recordedActive.length));
        }),
      );

/**
 * Shutdown of the live Terminals. It keeps each recorded tree, stops the exit
 * observers if it kept any (a kept tree has not exited, so nothing settles),
 * then closes the scope that holds the Terminal processes.
 */
export const releaseLiveTerminals = (
  state: LiveTerminalRuntimeState,
  terminals: Scope.Closeable,
): Effect.Effect<void> =>
  keepRecordedTerminals(state).pipe(
    Effect.flatMap((kept) =>
      kept === 0 ? Effect.void : FiberSet.clear(state.fibers),
    ),
    Effect.ensuring(Scope.close(terminals, Exit.void)),
  );

type SpawnCleanupSettlement = {
  readonly cleanup: "known_identity_members_complete" | "unknown";
  readonly exit:
    | { readonly code: null | number; readonly signal: null | string }
    | { readonly failed: true };
};

const unknownSpawnCleanup = (): SpawnCleanupSettlement => ({
  cleanup: "unknown",
  exit: { failed: true },
});

const performUnacknowledgedCleanup = Effect.fn(
  "LiveTerminal.performUnacknowledgedCleanup",
)(function* (
  process_: ManagedInteractiveTerminalProcess,
  input: { readonly generation: number; readonly terminalId: string },
): Effect.fn.Return<
  SpawnCleanupSettlement,
  ReturnType<typeof makeNodeRuntimeError>
> {
  const acknowledgement = yield* process_.terminalControl.close({
    generation: input.generation,
    nativeOperationSequence: 2,
    terminalId: input.terminalId,
  });
  const exit = yield* process_.exit;
  return {
    cleanup:
      acknowledgement.cleanup.state === "clean" && exit.state === "exited"
        ? "known_identity_members_complete"
        : "unknown",
    exit:
      exit.state === "exited"
        ? { code: exit.code, signal: exit.signal }
        : { failed: true },
  };
});

export const cleanupUnacknowledgedTerminal = Effect.fn(
  "LiveTerminal.cleanupUnacknowledgedSpawn",
)(function* (
  process_: ManagedInteractiveTerminalProcess,
  input: { readonly generation: number; readonly terminalId: string },
): Effect.fn.Return<SpawnCleanupSettlement> {
  return yield* performUnacknowledgedCleanup(process_, input).pipe(
    Effect.timeoutOrElse({
      duration: MAX_TERMINAL_CLOSE_WAIT_MS,
      orElse: () => Effect.succeed(unknownSpawnCleanup()),
    }),
    Effect.catch(() => Effect.succeed(unknownSpawnCleanup())),
  );
});
