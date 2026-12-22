import * as Protocol from "@maiaos/protocol";
import { DateTime, Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";

import { createTerminalLiveTracker } from "./osc.js";
import {
  type LiveTerminalOutputChunk,
  type LiveTerminalOutputPolicy,
  type LiveTerminalOutputService,
  notifyTerminal,
  type OutputChunk,
  type OutputState,
  type TerminalOutput,
} from "./state.js";

/** The first index in [low, high) where the monotonic `test` holds, else `high`. */
export const lowerBound = (
  low: number,
  high: number,
  test: (index: number) => boolean,
): number => {
  if (low >= high) return high;
  const middle = Math.floor((low + high) / 2);
  return test(middle)
    ? lowerBound(low, middle, test)
    : lowerBound(middle + 1, high, test);
};

export const generationFloor = (
  policy: LiveTerminalOutputPolicy,
  generation: number,
): bigint => BigInt(generation - 1) * policy.generationCursors;

const bytesBefore = (output: TerminalOutput, index: number): number =>
  output.chunks[index]?.bytesBefore ?? output.appendedBytes;

const linesBefore = (output: TerminalOutput, index: number): number =>
  output.chunks[index]?.linesBefore ?? output.appendedLines;

/** Drops the chunks before `index` and releases their bytes at once. */
const evictBefore = (
  state: OutputState,
  output: TerminalOutput,
  index: number,
): void => {
  const newest = output.chunks[index - 1];
  if (index <= output.start || newest === undefined) return;
  state.retainedBytes -=
    bytesBefore(output, index) - bytesBefore(output, output.start);
  state.retainedChunks -= index - output.start;
  output.chunks.fill(undefined, output.start, index);
  output.lostThrough = newest.cursor;
  output.live.pruneThrough(output.lostThrough);
  pruneResizesBefore(output, output.lostThrough);
  output.start = index;
  if (output.start * 2 < output.chunks.length) return;
  output.chunks.splice(0, output.start);
  output.start = 0;
};

const evictOverTerminalBounds = (
  state: OutputState,
  output: TerminalOutput,
): void => {
  const { policy } = state;
  const end = output.chunks.length;
  const keep = lowerBound(
    output.start,
    end,
    (index) =>
      output.appendedBytes - bytesBefore(output, index) <=
        policy.terminalBytes &&
      output.appendedLines - linesBefore(output, index) <=
        policy.terminalLines &&
      end - index <= policy.terminalChunks,
  );
  evictBefore(state, output, keep);
};

/** The index of the terminal's first held chunk appended after `order`. */
const firstAfterOrder = (output: TerminalOutput, order: number): number =>
  lowerBound(
    output.start,
    output.chunks.length,
    (index) => (output.chunks[index]?.order ?? Infinity) > order,
  );

const heldThroughOrder = (
  outputs: readonly TerminalOutput[],
  order: number,
): { readonly bytes: number; readonly chunks: number } =>
  outputs.reduce(
    (total, output) => {
      const index = firstAfterOrder(output, order);
      return {
        bytes:
          total.bytes +
          bytesBefore(output, index) -
          bytesBefore(output, output.start),
        chunks: total.chunks + index - output.start,
      };
    },
    { bytes: 0, chunks: 0 },
  );

/** Evicts the globally oldest chunks, across terminals, until both totals fit. */
const evictOverGlobalBounds = (state: OutputState): void => {
  const byteDeficit = state.retainedBytes - state.policy.globalBytes;
  const chunkDeficit = state.retainedChunks - state.policy.globalChunks;
  if (byteDeficit <= 0 && chunkDeficit <= 0) return;
  const outputs = [...state.terminals.values()].filter(
    (output) => output.start < output.chunks.length,
  );
  const cutoff = lowerBound(0, state.order, (order) => {
    const held = heldThroughOrder(outputs, order);
    return held.bytes >= byteDeficit && held.chunks >= chunkDeficit;
  });
  outputs.forEach((output) => {
    evictBefore(state, output, firstAfterOrder(output, cutoff));
  });
};

const lineCount = (bytes: Uint8Array): number =>
  bytes.reduce((count, byte) => count + (byte === 10 ? 1 : 0), 0);

const MAX_RETAINED_RESIZES = 1024;

const pruneResizesBefore = (output: TerminalOutput, cursor: bigint): void => {
  const keepIndex = output.resizes.findIndex(
    (event) => event.afterCursor > cursor,
  );
  const dropCount = keepIndex === -1 ? output.resizes.length : keepIndex;
  if (dropCount === 0) return;
  const lastDropped = output.resizes[dropCount - 1];
  if (lastDropped !== undefined) output.initialViewport = lastDropped.viewport;
  output.resizes.splice(0, dropCount);
};

const evictOverflowResizes = (output: TerminalOutput): void => {
  if (output.resizes.length <= MAX_RETAINED_RESIZES) return;
  const dropped = output.resizes.splice(
    0,
    output.resizes.length - MAX_RETAINED_RESIZES,
  );
  const last = dropped.at(-1);
  if (last === undefined) return;
  output.initialViewport = last.viewport;
  // Advance the screen replay floor so terminal.read and terminal.wait
  // keep every retained byte while screen replay skips pre-resize chunks.
  if (output.screenFloor < last.afterCursor) {
    output.screenFloor = last.afterCursor;
  }
  output.screenTruncated = true;
};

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

export const openOutput =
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

export const recordInitialViewportOutput =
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

export const markScreenTruncatedOutput =
  (state: OutputState): LiveTerminalOutputService["markScreenTruncated"] =>
  (terminalId, generation) =>
    Effect.sync(() => {
      const output = state.terminals.get(terminalId);
      if (output?.generation !== generation) return;
      output.screenTruncated = true;
      output.live.reset(false);
    });

export const recordResizeOutput =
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

export const appendOutput = (state: OutputState) =>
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
