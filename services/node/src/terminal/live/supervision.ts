import { Buffer } from "node:buffer";

import { MAX_TERMINAL_CLOSE_WAIT_MS } from "@maiaos/protocol";
import { Deferred, Effect, FiberSet, Semaphore, Stream } from "effect";

import type { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import type { ManagedInteractiveTerminalProcess } from "../../runtime/process/resource/contract/index.js";

import {
  type ActiveTerminal,
  type LiveTerminalRuntimeState,
  sha256,
  signalLiveTerminalFatal,
} from "./runtime-state.js";

const lineCount = (bytes: Uint8Array): number =>
  bytes.reduce((count, byte) => count + (byte === 10 ? 1 : 0), 0);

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

const drainOutput = (input: DrainInput) =>
  Stream.runForEach(input.entry.process.standardOutput, (chunk) =>
    input.state.database.appendLiveTerminalOutput({
      content: Buffer.from(chunk),
      contentDigest: sha256(chunk),
      generation: input.entry.generation,
      lineCount: lineCount(chunk),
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
              "The live Terminal output could not be durably recorded.",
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
    const snapshot = yield* input.entry.process.latestSnapshot;
    const cleanup =
      snapshot.cleanup.state === "terminated"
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

export const superviseLiveTerminalProcess = Effect.fn(
  "LiveTerminal.superviseProcess",
)(function* (
  state: LiveTerminalRuntimeState,
  terminalId: string,
  process_: ManagedInteractiveTerminalProcess,
) {
  const entry: ActiveTerminal = {
    generation: 1,
    mutationAdmission: yield* Semaphore.make(1),
    process: process_,
  };
  const outputDone = yield* Deferred.make<
    true,
    ReturnType<typeof makeNodeRuntimeError>
  >();
  state.active.set(terminalId, entry);
  const input = { done: outputDone, entry, state, terminalId };
  yield* FiberSet.run(state.fibers, drainOutput(input));
  yield* FiberSet.run(state.fibers, observeExit(input));
});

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
