import {
  type LiveTerminalFailure,
  MAX_TERMINAL_CLOSE_WAIT_MS,
} from "@maiaos/protocol";
import {
  Data,
  Deferred,
  Effect,
  Exit,
  FiberSet,
  Scope,
  Semaphore,
  Stream,
} from "effect";

import type { makeNodeRuntimeError } from "../../../runtime/errors/index.js";
import type { ManagedInteractiveTerminalProcess } from "../../../runtime/process/resource/contract/index.js";
import type { LiveTerminalViewport } from "../output/index.js";
import {
  type ActiveTerminal,
  type LiveTerminalRuntimeState,
  signalLiveTerminalFatal,
  terminalFailure,
} from "../runtime-state/index.js";

type SupervisionInput = {
  readonly entry: ActiveTerminal;
  readonly state: LiveTerminalRuntimeState;
  readonly terminalId: string;
};

/** How a Terminal's output ended: read to its end, or cut off by a lost helper, with its error. */
type DrainOutcome =
  "drained" | { readonly lost: ReturnType<typeof makeNodeRuntimeError> };

type DrainInput = SupervisionInput & {
  readonly done: Deferred.Deferred<
    DrainOutcome,
    ReturnType<typeof makeNodeRuntimeError>
  >;
};

/** A failure of the output stream of one Terminal's helper, kept apart from the Node's own failures. */
class HelperLost extends Data.TaggedError("HelperLost")<{
  readonly lost: ReturnType<typeof makeNodeRuntimeError>;
}> {}

/** Ends the Terminal of a lost helper alone: a warning, then the settlement in `settleObservedExit`. */
const reportLostHelper = (
  input: DrainInput,
  lost: ReturnType<typeof makeNodeRuntimeError>,
) =>
  Effect.logWarning(
    "maia.node.terminal_helper_lost",
    new Map<string, unknown>([
      ["code", lost.code],
      ["terminalId", input.terminalId],
    ]),
  ).pipe(Effect.andThen(Deferred.succeed(input.done, { lost })), Effect.asVoid);

const failOutput = (
  input: DrainInput,
  error: ReturnType<typeof makeNodeRuntimeError>,
) =>
  Deferred.fail(input.done, error).pipe(
    Effect.andThen(
      signalLiveTerminalFatal(
        input.state,
        error,
        "The live Terminal output could not be read.",
      ),
    ),
    Effect.asVoid,
  );

/**
 * Output goes to the in-memory buffer, never to storage (D-175).
 *
 * The split between a lost helper and a Node failure follows the origin. A
 * failure of the helper's own output stream (its connection failed closed, or
 * the helper vanished) means a lost helper: that Terminal ends alone, with
 * cleanup unknown. A failure of anything the Node owns, such as the output
 * buffer here or the database that records the settlement, stays fatal. When
 * in doubt, a failure stays fatal.
 */
const drainOutput = (input: DrainInput) =>
  Stream.runForEach(
    input.entry.process.standardOutput.pipe(
      Stream.mapError((lost) => new HelperLost({ lost })),
    ),
    (bytes) =>
      input.state.output.append({
        bytes,
        generation: input.entry.generation,
        terminalId: input.terminalId,
      }),
  ).pipe(
    Effect.matchEffect({
      onFailure: (error) =>
        error._tag === "HelperLost"
          ? reportLostHelper(input, error.lost)
          : failOutput(input, error),
      onSuccess: () =>
        Deferred.succeed(input.done, "drained").pipe(Effect.asVoid),
    }),
  );

const removeExactActive = (input: SupervisionInput): void => {
  if (
    input.state.active.get(input.terminalId)?.process === input.entry.process
  ) {
    input.state.active.delete(input.terminalId);
  }
};

type SpawnCleanupSettlement = {
  readonly cleanup: "known_identity_members_complete" | "unknown";
  readonly exit:
    | { readonly code: null | number; readonly signal: null | string }
    | { readonly failed: true; readonly failure?: LiveTerminalFailure };
};

/** A failed exit, with the host's reason when there is one. */
const failedExit = (failure: LiveTerminalFailure | undefined) =>
  failure === undefined
    ? { failed: true as const }
    : { failed: true as const, failure };

/** A lost helper's Terminal: cleanup unknown, and the error that lost it as the failure. */
const lostHelperCleanup = (
  lost: ReturnType<typeof makeNodeRuntimeError>,
): SpawnCleanupSettlement => ({
  cleanup: "unknown",
  exit: failedExit(terminalFailure("run", lost.message)),
});

const unknownSpawnCleanup = (): SpawnCleanupSettlement => ({
  cleanup: "unknown",
  exit: { failed: true },
});

/** What the helper reports of a process that ended: its exit, then its cleanup. */
const reportedSettlement = Effect.fn("LiveTerminal.reportedSettlement")(
  function* (
    process_: ManagedInteractiveTerminalProcess,
  ): Effect.fn.Return<
    SpawnCleanupSettlement,
    ReturnType<typeof makeNodeRuntimeError>
  > {
    const exit = yield* process_.exit;
    // The helper proves cleanup after EXIT, once the tree is empty.
    const proof = yield* Effect.result(process_.cleanup);
    return {
      cleanup:
        proof._tag === "Success" && proof.success.state === "clean"
          ? "known_identity_members_complete"
          : "unknown",
      exit:
        exit.state === "exited"
          ? { code: exit.code, signal: exit.signal }
          : failedExit(
              exit.hostFailure === undefined
                ? undefined
                : terminalFailure(
                    exit.hostFailure.phase,
                    `${exit.hostFailure.code}: ${exit.hostFailure.diagnostic}`,
                  ),
            ),
    };
  },
);

/**
 * A lost helper never answers its exit or its cleanup, so the output outcome
 * comes first and decides whether to wait for them.
 */
const settleObservedExit = Effect.fn("LiveTerminal.settleObservedExit")(
  function* (input: DrainInput) {
    const outcome = yield* Deferred.await(input.done);
    const settlement =
      outcome === "drained"
        ? yield* reportedSettlement(input.entry.process)
        : lostHelperCleanup(outcome.lost);
    yield* input.state.database.recordLiveTerminalProcessSettlement({
      ...settlement,
      generation: input.entry.generation,
      terminalId: input.terminalId,
    });
    yield* input.state.records?.remove(input.terminalId) ?? Effect.void;
    removeExactActive(input);
    yield* input.state.output.notifyExit(input.terminalId);
    yield* input.state.screen?.evict(input.terminalId) ?? Effect.void;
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

/**
 * A Terminal process and the generation the database holds for it.
 * `earlierCursors` is the most output cursors an earlier Node process issued
 * for that generation: 0n for a Terminal this Node launched.
 */
type SupervisedTerminal = {
  readonly earlierCursors: bigint;
  readonly generation: number;
  readonly process: ManagedInteractiveTerminalProcess;
  readonly screenTruncated?: boolean;
  readonly terminalId: string;
  readonly viewport?: LiveTerminalViewport;
};

const openSupervisedOutput = Effect.fn("LiveTerminal.openSupervisedOutput")(
  function* (state: LiveTerminalRuntimeState, supervised: SupervisedTerminal) {
    const {
      earlierCursors,
      generation,
      screenTruncated,
      terminalId,
      viewport,
    } = supervised;
    yield* state.output.open(terminalId, generation, earlierCursors);
    if (viewport !== undefined) {
      yield* state.output.recordInitialViewport(
        terminalId,
        generation,
        viewport,
      );
    }
    if (screenTruncated === true) {
      yield* state.output.markScreenTruncated(terminalId, generation);
    }
  },
);

export const superviseTerminalAtGeneration = Effect.fn(
  "LiveTerminal.superviseProcess",
)(function* (state: LiveTerminalRuntimeState, supervised: SupervisedTerminal) {
  const { generation, process: process_, terminalId } = supervised;
  const entry: ActiveTerminal = {
    generation,
    mutationAdmission: yield* Semaphore.make(1),
    process: process_,
  };
  yield* openSupervisedOutput(state, supervised);
  const outputDone = yield* Deferred.make<
    DrainOutcome,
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
    earlierCursors: 0n,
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
