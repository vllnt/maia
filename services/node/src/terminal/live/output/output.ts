import * as Protocol from "@maiaos/protocol";
import { DateTime, Deferred, Effect, type Scope } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";

import { createTerminalLiveTracker } from "./osc.js";
import { readOutput, screenReplayOutput, snapshotOutput } from "./replay.js";
import {
  evictOverflowResizes,
  evictOverGlobalBounds,
  evictOverTerminalBounds,
  generationFloor,
  lineCount,
  type LiveTerminalOutputChunk,
  type LiveTerminalOutputPolicy,
  liveTerminalOutputPolicy,
  type LiveTerminalOutputService,
  makeLiveMetadata,
  type OutputChunk,
  type OutputState,
  type TerminalOutput,
} from "./retention.js";
export {
  type LiveTerminalMetadataReader,
  type LiveTerminalOutputChunk,
  type LiveTerminalOutputPolicy,
  liveTerminalOutputPolicy,
  type LiveTerminalOutputService,
  type LiveTerminalOutputSnapshot,
  type LiveTerminalResizeEvent,
  type LiveTerminalScreenReplay,
  type LiveTerminalViewport,
} from "./retention.js";

/**
 * A terminal first seen lost every cursor up to `startCursor`: those of earlier
 * generations and of earlier Node processes.
 */
const terminalOutput = (
  state: OutputState,
  terminalId: string,
  startCursor: bigint,
): TerminalOutput => {
  const existing = state.terminals.get(terminalId);
  if (existing !== undefined) return existing;
  const created: TerminalOutput = {
    appendedBytes: 0,
    appendedLines: 0,
    chunks: [],
    generation: 1,
    head: startCursor,
    live: createTerminalLiveTracker(),
    lostThrough: startCursor,
    resizes: [],
    resizeSeq: 0,
    screenFloor: startCursor,
    screenTruncated: false,
    start: 0,
  };
  state.terminals.set(terminalId, created);
  return created;
};

const generationSaturated = (): NodeRuntimeError =>
  makeNodeRuntimeError(
    "saturated",
    "The live Terminal generation has no output cursors left.",
  );

/** Moves the head into `generation`'s range if `count` more cursors fit there. */
const enterGeneration = (
  state: OutputState,
  output: TerminalOutput,
  input: { readonly count: number; readonly generation: number },
): Effect.Effect<void, NodeRuntimeError> => {
  const floor = generationFloor(state.policy, input.generation);
  const head = output.head > floor ? output.head : floor;
  if (head + BigInt(input.count) >= floor + state.policy.generationCursors) {
    return Effect.fail(generationSaturated());
  }
  output.head = head;
  return Effect.void;
};

/** Appends one piece of at most the protocol's chunk size, copied out of the stream's buffer. */
const appendPiece = (
  state: OutputState,
  output: TerminalOutput,
  piece: Omit<OutputChunk, "bytesBefore" | "cursor" | "linesBefore" | "order">,
): void => {
  const bytes = new Uint8Array(piece.bytes);
  output.head += 1n;
  output.chunks.push({
    ...piece,
    bytes,
    bytesBefore: output.appendedBytes,
    cursor: output.head,
    linesBefore: output.appendedLines,
    order: state.order,
  });
  state.order += 1;
  output.appendedBytes += bytes.byteLength;
  output.appendedLines += lineCount(bytes);
  state.retainedBytes += bytes.byteLength;
  state.retainedChunks += 1;
  output.live.feed(bytes, { ...piece, cursor: output.head });
  evictOverTerminalBounds(state, output);
  evictOverGlobalBounds(state);
};

const pieces = (bytes: Uint8Array): readonly Uint8Array[] =>
  Array.from(
    {
      length: Math.ceil(
        bytes.byteLength / Protocol.MAX_TERMINAL_OUTPUT_CHUNK_BYTES,
      ),
    },
    (_, index) =>
      bytes.subarray(
        index * Protocol.MAX_TERMINAL_OUTPUT_CHUNK_BYTES,
        (index + 1) * Protocol.MAX_TERMINAL_OUTPUT_CHUNK_BYTES,
      ),
  );

const resetGeneration = (
  output: TerminalOutput,
  generation: number,
  floor: bigint,
): void => {
  output.generation = generation;
  output.live.reset(true);
  output.resizes = [];
  output.screenFloor = floor;
  delete output.initialViewport;
};

const openOutput =
  (state: OutputState): LiveTerminalOutputService["open"] =>
  (terminalId, generation, earlierCursors) =>
    earlierCursors >= state.policy.generationCursors
      ? Effect.fail(generationSaturated())
      : Effect.suspend(() => {
          const floor =
            generationFloor(state.policy, generation) + earlierCursors;
          const output = terminalOutput(state, terminalId, floor);
          if (output.generation !== generation) {
            resetGeneration(output, generation, floor);
            output.screenTruncated = false;
            delete output.latestViewport;
          } else if (earlierCursors > 0n) output.live.reset(false);
          return enterGeneration(state, output, { count: 0, generation });
        });

const recordInitialViewportOutput =
  (state: OutputState): LiveTerminalOutputService["recordInitialViewport"] =>
  (terminalId, generation, viewport) =>
    Effect.sync(() => {
      const output = terminalOutput(
        state,
        terminalId,
        generationFloor(state.policy, generation),
      );
      output.generation = generation;
      output.initialViewport ??= viewport;
      output.latestViewport ??= viewport;
    });

const markScreenTruncatedOutput =
  (state: OutputState): LiveTerminalOutputService["markScreenTruncated"] =>
  (terminalId, generation) =>
    Effect.sync(() => {
      const output = state.terminals.get(terminalId);
      if (output?.generation !== generation) return;
      output.screenTruncated = true;
      output.live.reset(false);
    });

const recordResizeOutput =
  (state: OutputState): LiveTerminalOutputService["recordResize"] =>
  (terminalId, generation, viewport) =>
    Effect.sync(() => {
      const floor = generationFloor(state.policy, generation);
      const output = terminalOutput(state, terminalId, floor);
      if (output.generation !== generation)
        resetGeneration(output, generation, floor);
      output.latestViewport = viewport;
      output.resizeSeq += 1;
      // Native TIOCSWINSZ and stdout drain run independently; flag uncertain
      // resize-boundary replay as truncated rather than claiming exact order.
      output.screenTruncated = true;
      output.resizes.push({
        afterCursor: output.head,
        generation,
        seq: output.resizeSeq,
        viewport,
      });
      evictOverflowResizes(output);
    });

const appendOutput = (state: OutputState) =>
  Effect.fn("LiveTerminalOutput.append")(function* (
    chunk: LiveTerminalOutputChunk,
  ) {
    const now = yield* DateTime.now;
    const recordedAt = DateTime.formatIso(now);
    const parts = pieces(chunk.bytes);
    const { generation, terminalId } = chunk;
    const floor = generationFloor(state.policy, generation);
    const output = terminalOutput(state, terminalId, floor);
    if (output.generation !== generation)
      resetGeneration(output, generation, floor);
    yield* enterGeneration(state, output, { count: parts.length, generation });
    output.lastOutputAtMs = DateTime.toEpochMillis(now);
    parts.forEach((bytes) => {
      appendPiece(state, output, { bytes, generation, recordedAt });
    });
    yield* notifyTerminal(state, terminalId);
  });

const removeWaiter = (
  state: OutputState,
  terminalId: string,
  waiter: Deferred.Deferred<true>,
) => {
  const set = state.waiters.get(terminalId);
  if (set === undefined) return;
  set.delete(waiter);
  if (set.size === 0) state.waiters.delete(terminalId);
};

const notifyTerminal = (state: OutputState, terminalId: string) =>
  Effect.suspend(() => {
    const set = state.waiters.get(terminalId);
    if (set === undefined) return Effect.void;
    state.waiters.delete(terminalId);
    return Effect.forEach(
      [...set],
      (waiter) => Effect.asVoid(Deferred.succeed(waiter, true)),
      { discard: true },
    );
  });

const registerWaiter = (state: OutputState, terminalId: string) =>
  Effect.acquireRelease(
    Deferred.make<true>().pipe(
      Effect.tap((waiter) =>
        Effect.sync(() => {
          const set = state.waiters.get(terminalId) ?? new Set();
          set.add(waiter);
          state.waiters.set(terminalId, set);
        }),
      ),
    ),
    (waiter) =>
      Effect.sync(() => {
        removeWaiter(state, terminalId, waiter);
      }),
  );

const closeOutput = (state: OutputState) =>
  Effect.forEach(
    [...state.waiters.values()].flatMap((set) => [...set]),
    (waiter) => Effect.asVoid(Deferred.succeed(waiter, true)),
    { discard: true },
  ).pipe(
    Effect.andThen(
      Effect.sync(() => {
        state.waiters.clear();
        state.terminals.clear();
      }),
    ),
  );

/** The bounded output buffer of every live terminal, released with its scope. */
export const makeLiveTerminalOutput = Effect.fn("LiveTerminalOutput.make")(
  function* (
    policy: LiveTerminalOutputPolicy = liveTerminalOutputPolicy,
  ): Effect.fn.Return<LiveTerminalOutputService, never, Scope.Scope> {
    const state: OutputState = {
      order: 0,
      policy,
      retainedBytes: 0,
      retainedChunks: 0,
      terminals: new Map(),
      waiters: new Map(),
    };
    yield* Effect.addFinalizer(() => closeOutput(state));
    return {
      append: appendOutput(state),
      liveMetadata: makeLiveMetadata(state),
      markScreenTruncated: markScreenTruncatedOutput(state),
      notifyExit: (terminalId) =>
        Effect.sync(() => {
          state.terminals.get(terminalId)?.live.reset(false);
        }).pipe(Effect.andThen(notifyTerminal(state, terminalId))),
      open: openOutput(state),
      read: readOutput(state),
      recordInitialViewport: recordInitialViewportOutput(state),
      recordResize: recordResizeOutput(state),
      registerWaiter: (terminalId) => registerWaiter(state, terminalId),
      screenReplay: screenReplayOutput(state),
      snapshot: snapshotOutput(state),
      waiterCount: () => state.waiters.size,
    };
  },
);
