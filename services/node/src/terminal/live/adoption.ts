import { Effect, Option, Scope } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import {
  hasAdoption,
  type ManagedAdoptedTerminalProcess,
  processResourceManagerAdopt,
} from "../../runtime/process/resource/contract/index.js";
import type { KeptTerminalRecord, KeptTerminalRecords } from "../kept/index.js";
import type { LiveTerminalAdoptionPoint } from "../storage/live/index.js";

import type { LiveTerminalRuntimeState } from "./runtime-state/index.js";
import { superviseTerminalAtGeneration } from "./supervision/index.js";

/**
 * The manager takes the Terminal back through its helper, which alone decides
 * whether the lease still holds: no answer, an ended lease and a refused
 * token all fail here, and the manager guesses nothing.
 */
const adoptProcess = (
  state: LiveTerminalRuntimeState,
  record: KeptTerminalRecord,
  point: LiveTerminalAdoptionPoint,
): Effect.Effect<ManagedAdoptedTerminalProcess, NodeRuntimeError> => {
  const { manager, scope } = state;
  return hasAdoption(manager)
    ? manager[processResourceManagerAdopt]({
        adoption: record.adoption,
        request: {
          ...record.request,
          interactiveTerminal: {
            ...record.request.interactiveTerminal,
            generation: point.generation,
            nativeOperationSequence: point.nativeOperationSequence,
          },
        },
      }).pipe(Scope.provide(scope))
    : Effect.fail(
        makeNodeRuntimeError(
          "transport_failed",
          "The process manager cannot adopt a Terminal.",
        ),
      );
};

/**
 * A Terminal the database holds as running that the manager cannot take back
 * ends disconnected with its cleanup unknown, and a log line says so. The
 * helper ends the tree when its lease runs out.
 */
const endNotAdopted = (
  state: LiveTerminalRuntimeState,
  terminalId: string,
  point: LiveTerminalAdoptionPoint,
): Effect.Effect<void, NodeRuntimeError> =>
  Effect.logWarning(
    "maia.node.terminal_not_adopted",
    new Map<string, unknown>([["terminalId", terminalId]]),
  ).pipe(
    Effect.andThen(
      state.database.recordLiveTerminalProcessSettlement({
        cleanup: "unknown",
        exit: { failed: true },
        generation: point.generation,
        terminalId,
      }),
    ),
  );

const currentViewport = (state: LiveTerminalRuntimeState, terminalId: string) =>
  state.database.showTerminal(terminalId).pipe(
    Effect.map((row) =>
      "viewport" in row.terminal ? { viewport: row.terminal.viewport } : {},
    ),
    Effect.catch(() => Effect.succeed({})),
  );

const adoptRecorded = Effect.fn("LiveTerminal.adoptRecorded")(function* (
  state: LiveTerminalRuntimeState,
  records: KeptTerminalRecords,
  terminalId: string,
): Effect.fn.Return<void, NodeRuntimeError> {
  const point = yield* state.database.readLiveTerminalAdoptionPoint(terminalId);
  if (point === undefined) return yield* records.remove(terminalId);
  const record = yield* records.read(terminalId);
  const adopted = Option.isNone(record)
    ? Option.none<ManagedAdoptedTerminalProcess>()
    : yield* adoptProcess(state, record.value, point).pipe(Effect.option);
  if (Option.isNone(adopted)) {
    yield* endNotAdopted(state, terminalId, point);
    return yield* records.remove(terminalId);
  }
  const viewport = yield* currentViewport(state, terminalId);
  yield* superviseTerminalAtGeneration(state, {
    ...viewport,
    earlierCursors:
      adopted.value.firstFrameIndex ?? adopted.value.earlierOutputBytes,
    generation: point.generation,
    process: adopted.value,
    screenTruncated: true,
    terminalId,
  });
});

/**
 * Before the Node accepts requests: takes back each Terminal whose helper kept
 * its tree and the database still holds as running, and supervises it again. A
 * record whose Terminal is not running is stale and goes. A helper that kept a
 * replay tail replays its frames first, and they take the cursors the earlier
 * Node issued, so a cursor in the tail reads on without a gap. Any other output
 * starts above every cursor an earlier Node issued for the Terminal: the helper
 * counted the output bytes it sent them, and a cursor takes one.
 */
export const adoptKeptTerminals = (
  state: LiveTerminalRuntimeState,
): Effect.Effect<void, NodeRuntimeError> => {
  const { records } = state;
  return records === undefined
    ? Effect.void
    : records.ids.pipe(
        Effect.flatMap((terminalIds) =>
          Effect.forEach(
            terminalIds,
            (terminalId) => adoptRecorded(state, records, terminalId),
            { discard: true },
          ),
        ),
      );
};
