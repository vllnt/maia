import * as Protocol from "@maiaos/protocol";
import type { Deferred, Effect, Scope } from "effect";

import type { NodeRuntimeError } from "../../../runtime/errors/index.js";

import type { TerminalLiveTracker } from "./osc.js";

/**
 * Bounds of the in-memory output buffer: the scrollback limits stored output
 * had, plus a global chunk count, because every chunk costs memory beyond its
 * bytes. Output never reaches SQLite or another file (D-175).
 *
 * Generation `g` owns the chunk cursors after `(g - 1) × generationCursors`
 * and before `g × generationCursors`. Recovery disconnects every generation
 * still running when a Node restarts, so a later Node process writes cursors
 * of later generations. A Terminal a Node takes back from its helper keeps its
 * generation instead: the helper counts the output bytes it sent to earlier
 * Nodes, and a Node issues at most one cursor per byte it receives, so the new
 * process starts above the generation's floor by that byte count and never
 * repeats a cursor an earlier process issued. It reports those cursors as lost.
 */
export type LiveTerminalOutputPolicy = {
  readonly generationCursors: bigint;
  readonly globalBytes: number;
  readonly globalChunks: number;
  readonly terminalBytes: number;
  readonly terminalChunks: number;
  readonly terminalLines: number;
};

export const liveTerminalOutputPolicy: LiveTerminalOutputPolicy = {
  generationCursors: 2n ** 47n,
  globalBytes: Protocol.MAX_TERMINAL_DURABLE_SCROLLBACK_BYTES_GLOBAL,
  globalChunks: 131_072,
  terminalBytes: Protocol.MAX_TERMINAL_SCROLLBACK_BYTES,
  terminalChunks: 50_000,
  terminalLines: Protocol.MAX_TERMINAL_SCROLLBACK_LINES,
};

/** `bytesBefore` and `linesBefore` count what the terminal appended before this chunk. */
export type OutputChunk = {
  readonly bytes: Uint8Array;
  readonly bytesBefore: number;
  readonly cursor: bigint;
  readonly generation: number;
  readonly linesBefore: number;
  readonly order: number;
  readonly recordedAt: string;
};

export type LiveTerminalViewport = {
  readonly columns: number;
  readonly rows: number;
};

export type LiveTerminalResizeEvent = {
  readonly afterCursor: bigint;
  readonly generation: number;
  readonly seq: number;
  readonly viewport: LiveTerminalViewport;
};

export type LiveTerminalScreenReplay = {
  readonly chunks: readonly {
    readonly bytes: Uint8Array;
    readonly cursor: bigint;
  }[];
  readonly head: bigint;
  readonly headViewport?: LiveTerminalViewport;
  readonly initialViewport?: LiveTerminalViewport;
  readonly latestResizeSeq: number;
  readonly resizes: readonly LiveTerminalResizeEvent[];
  readonly resyncRequired: boolean;
  readonly truncated: boolean;
};

/**
 * One terminal's chunks, held from `start`, oldest first; eviction empties
 * their slots at once. The buffer lost every cursor up to `lostThrough`: it
 * evicted them, or an earlier Node process issued them.
 */
export type TerminalOutput = {
  appendedBytes: number;
  appendedLines: number;
  readonly chunks: (OutputChunk | undefined)[];
  generation: number;
  head: bigint;
  initialViewport?: LiveTerminalViewport;
  lastOutputAtMs?: number;
  latestViewport?: LiveTerminalViewport;
  readonly live: TerminalLiveTracker;
  lostThrough: bigint;
  resizes: LiveTerminalResizeEvent[];
  resizeSeq: number;
  screenFloor: bigint;
  screenTruncated: boolean;
  start: number;
};

export type OutputState = {
  order: number;
  readonly policy: LiveTerminalOutputPolicy;
  retainedBytes: number;
  retainedChunks: number;
  readonly terminals: Map<string, TerminalOutput>;
  readonly waiters: Map<string, Set<Deferred.Deferred<true>>>;
};

export type LiveTerminalOutputSnapshot = {
  readonly chunks: readonly {
    readonly bytes: Uint8Array;
    readonly cursor: bigint;
  }[];
  readonly gap?: Protocol.TerminalReadResult["gap"];
  readonly head: bigint;
  readonly lastOutputAtMs?: number;
};

export type LiveTerminalOutputChunk = {
  readonly bytes: Uint8Array;
  readonly generation: number;
  readonly terminalId: string;
};

export type LiveTerminalMetadataReader = ReturnType<typeof makeLiveMetadata>;

export type LiveTerminalOutputService = {
  /** Records one output chunk, evicting the oldest output past the bounds. */
  readonly append: (
    chunk: LiveTerminalOutputChunk,
  ) => Effect.Effect<void, NodeRuntimeError>;
  readonly liveMetadata: LiveTerminalMetadataReader;
  readonly markScreenTruncated: (
    terminalId: string,
    generation: number,
  ) => Effect.Effect<void>;
  readonly notifyExit: (terminalId: string) => Effect.Effect<void>;
  /**
   * Starts holding output for a generation. `earlierCursors` is the most
   * cursors an earlier Node process issued for it: the buffer starts above
   * them, reports them lost, and fails with `saturated` when they leave no
   * cursor in the generation's range. A Terminal this Node process launched
   * passes 0n. A terminal this process already holds keeps its cursors.
   */
  readonly open: (
    terminalId: string,
    generation: number,
    earlierCursors: bigint,
  ) => Effect.Effect<void, NodeRuntimeError>;
  /** Serves `terminal.read` for an exact terminal record from memory. */
  readonly read: (
    terminal: Protocol.Terminal,
    parameters: Protocol.TerminalReadParameters,
  ) => Effect.Effect<Protocol.TerminalReadResult, NodeRuntimeError>;
  readonly recordInitialViewport: (
    terminalId: string,
    generation: number,
    viewport: LiveTerminalViewport,
  ) => Effect.Effect<void>;
  readonly recordResize: (
    terminalId: string,
    generation: number,
    viewport: LiveTerminalViewport,
  ) => Effect.Effect<void>;
  readonly registerWaiter: (
    terminalId: string,
  ) => Effect.Effect<Deferred.Deferred<true>, never, Scope.Scope>;
  readonly screenReplay: (
    terminal: Protocol.Terminal,
    after?: { readonly cursor: bigint; readonly resizeSeq: number },
  ) => Effect.Effect<LiveTerminalScreenReplay>;
  readonly snapshot: (
    terminal: Protocol.Terminal,
    afterCursor?: string,
  ) => Effect.Effect<LiveTerminalOutputSnapshot, NodeRuntimeError>;
  readonly waiterCount: () => number;
};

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

export const evictOverTerminalBounds = (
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
export const evictOverGlobalBounds = (state: OutputState): void => {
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

export const lineCount = (bytes: Uint8Array): number =>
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

export const evictOverflowResizes = (output: TerminalOutput): void => {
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

export const makeLiveMetadata = (state: OutputState) => ({
  liveEvents: (id: string, generation: number) => {
    const out = state.terminals.get(id);
    const events =
      out?.generation === generation ? out.live.snapshotEvents() : [];
    return events.length > 0 ? { events, generation } : undefined;
  },
  liveSummary: (id: string, generation: number) => {
    const out = state.terminals.get(id);
    const block =
      out?.generation === generation ? out.live.latestBlock() : undefined;
    return block ? { block, generation, terminalId: id } : undefined;
  },
});
