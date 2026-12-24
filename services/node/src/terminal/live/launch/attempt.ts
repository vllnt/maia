import {
  type LiveTerminalCreateParameters,
  type LiveTerminalCreateResult,
  type LiveTerminalMutationOutcomeUnknown,
  MAX_TERMINAL_MUTATION_WAIT_MS,
} from "@maiaos/protocol";
import { Effect, Scope } from "effect";

import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";
import type { ManagedInteractiveTerminalProcess } from "../../../runtime/process/resource/contract/index.js";
import type { LiveTerminalMutationRecord } from "../../storage/live/index.js";
import {
  type LiveTerminalRuntimeState,
  mutationIdentity,
  recordLiveTerminalAcknowledgementLost,
  recordLiveTerminalInterrupted,
  recordLiveTerminalUnknown,
} from "../runtime-state/index.js";
import { cleanupUnacknowledgedTerminal } from "../supervision/index.js";

import {
  type LiveTerminalLaunchDependencies,
  type PreparedLaunch,
  requireInteractiveProcess,
} from "./preflight.js";

type RestoreInterruptibility = <TValue, TError, TRequirements>(
  effect: Effect.Effect<TValue, TError, TRequirements>,
) => Effect.Effect<TValue, TError, TRequirements>;

type AttemptInput = PreparedLaunch & {
  readonly dependencies: LiveTerminalLaunchDependencies;
  readonly parameters: LiveTerminalCreateParameters;
  readonly requestDigest: string;
  readonly runtime: LiveTerminalRuntimeState;
};

const spawnLiveTerminal = (
  input: AttemptInput,
  restore: RestoreInterruptibility,
) =>
  restore(
    input.runtime.manager.spawn(input.request).pipe(
      Scope.provide(input.runtime.scope),
      Effect.flatMap(requireInteractiveProcess),
      Effect.timeoutOrElse({
        duration: MAX_TERMINAL_MUTATION_WAIT_MS,
        orElse: () =>
          Effect.fail(
            makeNodeRuntimeError(
              "deadline_exceeded",
              "The live Terminal launch acknowledgement deadline expired.",
              true,
            ),
          ),
      }),
    ),
  );

const removeExactActiveProcess = (
  state: LiveTerminalRuntimeState,
  terminalId: string,
  process_: ManagedInteractiveTerminalProcess,
): void => {
  if (state.active.get(terminalId)?.process === process_) {
    state.active.delete(terminalId);
  }
};

/** Forgets a launched Terminal: no active entry and no adoption record. */
const forgetLaunchedTerminal = (
  state: LiveTerminalRuntimeState,
  terminalId: string,
  process_: ManagedInteractiveTerminalProcess,
): Effect.Effect<void> =>
  Effect.sync(() => {
    removeExactActiveProcess(state, terminalId, process_);
  }).pipe(Effect.andThen(state.records?.remove(terminalId) ?? Effect.void));

/**
 * Stores the record a later Node needs to adopt this Terminal. A Terminal
 * without a record is not adoptable, so the runtime does not keep its tree at
 * shutdown; a failed write never fails the launch.
 */
const recordKeptTerminal = (
  input: AttemptInput,
  process_: ManagedInteractiveTerminalProcess,
): Effect.Effect<void> => {
  const { records } = input.runtime;
  const { lease } = process_;
  return records === undefined || lease === undefined
    ? Effect.void
    : records
        .write(input.mutation.terminalId, {
          adoption: lease.adoption,
          request: input.request,
        })
        .pipe(
          Effect.catch(() =>
            Effect.logWarning("maia.node.terminal_not_adoptable"),
          ),
        );
};

const acknowledgementLostCompensation = (input: {
  readonly attempted: LiveTerminalMutationRecord;
  readonly process_: ManagedInteractiveTerminalProcess;
  readonly requestDigest: string;
  readonly state: LiveTerminalRuntimeState;
}) =>
  cleanupUnacknowledgedTerminal(input.process_, {
    generation: input.attempted.generation,
    terminalId: input.attempted.terminalId,
  }).pipe(
    Effect.tap(() =>
      forgetLaunchedTerminal(
        input.state,
        input.attempted.terminalId,
        input.process_,
      ),
    ),
    Effect.flatMap((settlement) =>
      recordLiveTerminalAcknowledgementLost({
        mutation: input.attempted,
        requestDigest: input.requestDigest,
        settlement,
        state: input.state,
      }),
    ),
  );

type LaunchedCreateInput = AttemptInput & {
  readonly attempted: LiveTerminalMutationRecord;
  readonly process_: ManagedInteractiveTerminalProcess;
};

const superviseLaunchedCreate = (
  input: LaunchedCreateInput,
  restore: RestoreInterruptibility,
  cleanup: ReturnType<typeof acknowledgementLostCompensation>,
) =>
  restore(
    input.dependencies
      .supervise(input.runtime, input.attempted.terminalId, input.process_)
      .pipe(
        Effect.andThen(
          input.runtime.output.recordInitialViewport(
            input.attempted.terminalId,
            1,
            {
              columns: input.parameters.columns,
              rows: input.parameters.rows,
            },
          ),
        ),
      ),
  ).pipe(
    Effect.as(true as const),
    Effect.catch(() => cleanup.pipe(Effect.map((result) => ({ result })))),
    Effect.onInterrupt(() => cleanup.pipe(Effect.asVoid)),
  );

const completeLaunchedCreate = Effect.fn("LiveTerminal.completeLaunchedCreate")(
  function* (input: LaunchedCreateInput, restore: RestoreInterruptibility) {
    const cleanup = acknowledgementLostCompensation({
      attempted: input.attempted,
      process_: input.process_,
      requestDigest: input.requestDigest,
      state: input.runtime,
    });
    const supervised = yield* superviseLaunchedCreate(input, restore, cleanup);
    if (supervised !== true) return supervised.result;
    return yield* input.runtime.database
      .acknowledgeLiveTerminalCreate({
        commandId: input.parameters.commandId,
        requestDigest: input.requestDigest,
      })
      .pipe(Effect.catch(() => cleanup));
  },
);

const claimAttemptedMutation = Effect.fn("LiveTerminal.claimAttemptedMutation")(
  function* (input: AttemptInput) {
    const claimed =
      yield* input.runtime.database.claimLiveTerminalMutationDispatch({
        ...mutationIdentity(input.mutation),
        verifyAuthority: input.verifyAuthority,
      });
    return yield* input.runtime.database.markLiveTerminalMutationAttempted(
      mutationIdentity(claimed),
    );
  },
);

const spawnAttemptedTerminal = (
  input: AttemptInput,
  attempted: LiveTerminalMutationRecord,
  restore: RestoreInterruptibility,
) =>
  spawnLiveTerminal(input, restore).pipe(
    Effect.map((process_) => ({ process_, state: "launched" as const })),
    Effect.catch((error) =>
      recordLiveTerminalUnknown({
        error,
        mutation: attempted,
        requestDigest: input.requestDigest,
        state: input.runtime,
        step: "launch",
      }).pipe(Effect.map((result) => ({ result, state: "unknown" as const }))),
    ),
    Effect.onInterrupt(() =>
      recordLiveTerminalInterrupted(
        input.runtime,
        attempted,
        input.requestDigest,
      ),
    ),
  );

/**
 * What an attempt settles to: the acknowledged create, or any recorded
 * unknown outcome. The lead checks it against the create result schema.
 */
type AttemptedCreateResult =
  | Extract<LiveTerminalCreateResult, { readonly outcome: "acknowledged" }>
  | LiveTerminalMutationOutcomeUnknown;

export const executeAttemptedCreate = Effect.fn(
  "LiveTerminal.executeAttemptedCreate",
)(function* (
  input: AttemptInput,
  restore: RestoreInterruptibility,
): Effect.fn.Return<
  AttemptedCreateResult,
  ReturnType<typeof makeNodeRuntimeError>
> {
  const attempted = yield* claimAttemptedMutation(input);
  const launched = yield* spawnAttemptedTerminal(input, attempted, restore);
  if (launched.state === "unknown") return launched.result;
  yield* recordKeptTerminal(input, launched.process_);
  return yield* completeLaunchedCreate(
    { ...input, attempted, process_: launched.process_ },
    restore,
  );
});
