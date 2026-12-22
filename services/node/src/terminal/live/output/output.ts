import { Buffer } from "node:buffer";

import * as Protocol from "@maiaos/protocol";
import { DateTime, Deferred, Effect, type Scope } from "effect";

import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";

import { createTerminalLiveTracker, type TerminalLiveTracker } from "./osc.js";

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
type OutputChunk = {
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
type TerminalOutput = {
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

type OutputState = {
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
const lowerBound = (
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

const generationFloor = (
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

type OutputView = { readonly head: bigint; readonly lostThrough: bigint };

/**
 * Where the cursors of a terminal stand when this Node process holds no
 * output for it. This process owns a generation after `open` registered
 * it, so a missing entry means an earlier Node process may have issued cursors in
 * the generation's range, whatever state recovery left the terminal in (it
 * skips a terminal with a prepared mutation, which stays running or closing).
 * Such a terminal starts at the next generation's floor, above every cursor
 * already issued. A creating terminal has launched nothing yet, so it starts
 * at its own floor.
 */
const viewWithoutOutput = (
  policy: LiveTerminalOutputPolicy,
  terminal: Protocol.Terminal,
): OutputView => {
  if (!("generation" in terminal)) return { head: 0n, lostThrough: 0n };
  const floor = generationFloor(
    policy,
    terminal.state === "creating"
      ? terminal.generation
      : terminal.generation + 1,
  );
  return { head: floor, lostThrough: floor };
};

/** Held chunks after `after`, at most `count`, in cursor order. */
const chunksAfter = (
  output: TerminalOutput | undefined,
  after: bigint,
  count: number,
): readonly OutputChunk[] => {
  if (output === undefined) return [];
  const first = lowerBound(
    output.start,
    output.chunks.length,
    (index) => (output.chunks[index]?.cursor ?? 0n) > after,
  );
  return output.chunks
    .slice(first, first + count)
    .filter((chunk): chunk is OutputChunk => chunk !== undefined);
};

const projectChunk = (terminal: Protocol.Terminal, chunk: OutputChunk) =>
  Protocol.terminalChunkSchema.parse({
    bytesBase64: Buffer.from(chunk.bytes).toString("base64"),
    capability: "capability" in terminal ? terminal.capability : undefined,
    cursor: chunk.cursor.toString(),
    generation: chunk.generation,
    recordedAt: chunk.recordedAt,
    schemaVersion: "maia.terminal-observer-event/v1alpha1",
    terminalId: terminal.id,
  });

const parseReadParameters = (parameters: Protocol.TerminalReadParameters) =>
  Effect.try({
    catch: (error) =>
      asNodeRuntimeError(
        error,
        "frame_invalid",
        "The terminal read parameters are invalid.",
      ),
    try: () => Protocol.terminalReadParametersSchema.parse(parameters),
  });

const readGap = (
  after: bigint | undefined,
  view: OutputView,
  oldestCursor: bigint | undefined,
) =>
  after !== undefined && after < view.lostThrough
    ? {
        oldestAvailableCursor: (oldestCursor ?? view.head).toString(),
        reason: "cursor_expired" as const,
        recovery: "resync-required" as const,
      }
    : undefined;

const readRange = (
  state: OutputState,
  terminal: Protocol.Terminal,
  query: { readonly after?: bigint; readonly limit?: number },
) => {
  const output = state.terminals.get(terminal.id);
  const view = output ?? viewWithoutOutput(state.policy, terminal);
  if (query.after !== undefined && query.after > view.head)
    return Effect.fail(
      makeNodeRuntimeError(
        "storage_conflict",
        "The terminal chunk cursor is ahead of the terminal output head.",
      ),
    );
  const max = output === undefined ? 0 : output.chunks.length - output.start;
  const chunks = chunksAfter(output, query.after ?? -1n, query.limit ?? max);
  const gap = readGap(query.after, view, chunks[0]?.cursor);
  return Effect.succeed({
    chunks,
    ...(gap === undefined ? {} : { gap }),
    head: view.head,
    ...(output?.lastOutputAtMs === undefined
      ? {}
      : { lastOutputAtMs: output.lastOutputAtMs }),
  });
};

const projectPage = (
  terminal: Protocol.Terminal,
  range: Omit<LiveTerminalOutputSnapshot, "chunks"> & {
    readonly chunks: readonly OutputChunk[];
  },
  limit: number,
) => {
  const visible = range.chunks.slice(0, limit);
  const last = visible.at(-1);
  return Protocol.terminalReadResultSchema.parse({
    ...(range.gap === undefined ? {} : { gap: range.gap }),
    headChunkCursor: range.head.toString(),
    items: visible.map((chunk) => projectChunk(terminal, chunk)),
    method: "terminal.read",
    ...(range.chunks.length > limit && last !== undefined
      ? { nextChunkCursor: last.cursor.toString() }
      : {}),
    terminalId: terminal.id,
  });
};

const readOutput =
  (state: OutputState): LiveTerminalOutputService["read"] =>
  (terminal, rawParameters) =>
    Effect.gen(function* () {
      const { afterChunkCursor, limit } =
        yield* parseReadParameters(rawParameters);
      const range = yield* readRange(state, terminal, {
        after: BigInt(afterChunkCursor),
        limit: limit + 1,
      });
      return yield* Effect.try({
        catch: (error) =>
          asNodeRuntimeError(
            error,
            "storage_failed",
            "The terminal output page could not be projected.",
          ),
        try: () => projectPage(terminal, range, limit),
      });
    });

const snapshotOutput =
  (state: OutputState): LiveTerminalOutputService["snapshot"] =>
  (terminal, afterCursor) =>
    readRange(
      state,
      terminal,
      afterCursor === undefined ? {} : { after: BigInt(afterCursor) },
    );

const replayWithoutOutput = (
  state: OutputState,
  terminal: Protocol.Terminal,
  after: undefined | { readonly cursor: bigint; readonly resizeSeq: number },
): LiveTerminalScreenReplay => {
  const view = viewWithoutOutput(state.policy, terminal);
  const viewport = "viewport" in terminal ? terminal.viewport : undefined;
  return {
    chunks: [],
    head: view.head,
    ...(viewport === undefined
      ? {}
      : { headViewport: viewport, initialViewport: viewport }),
    latestResizeSeq: 0,
    resizes: [],
    resyncRequired: after !== undefined,
    truncated: terminal.state !== "creating",
  };
};

const effectiveScreenFloor = (output: TerminalOutput): bigint =>
  output.screenFloor > output.lostThrough
    ? output.screenFloor
    : output.lostThrough;

const replayEntries = (
  output: TerminalOutput,
  input: {
    readonly after?: { readonly cursor: bigint; readonly resizeSeq: number };
    readonly generation: number;
    readonly resyncRequired: boolean;
  },
) => {
  const floor = effectiveScreenFloor(output);
  const startAfter = input.resyncRequired
    ? floor
    : (input.after?.cursor ?? floor);
  const max = output.chunks.length - output.start;
  const chunks = chunksAfter(output, startAfter, max)
    .filter((c) => c.generation === input.generation && c.cursor <= output.head)
    .map(({ bytes, cursor }) => ({ bytes, cursor }));
  const resizes = output.resizes.filter(
    (r) =>
      r.generation === input.generation &&
      r.afterCursor <= output.head &&
      (input.resyncRequired || r.seq > (input.after?.resizeSeq ?? 0)),
  );
  return { chunks, resizes };
};

const needsResync = (
  output: TerminalOutput,
  after?: { readonly cursor: bigint; readonly resizeSeq: number },
): boolean => {
  const oldestResize = output.resizes[0];
  return (
    after === undefined ||
    after.cursor < effectiveScreenFloor(output) ||
    (oldestResize !== undefined && after.resizeSeq + 1 < oldestResize.seq)
  );
};

const replayViewports = (
  output: TerminalOutput,
  terminal: Protocol.Terminal,
) => {
  const fallback = "viewport" in terminal ? terminal.viewport : undefined;
  const initialViewport = output.initialViewport ?? fallback;
  const headViewport = output.latestViewport ?? initialViewport;
  return {
    ...(headViewport === undefined ? {} : { headViewport }),
    ...(initialViewport === undefined ? {} : { initialViewport }),
  };
};

const replayWithOutput = (
  state: OutputState,
  output: TerminalOutput,
  input: {
    readonly after?: { readonly cursor: bigint; readonly resizeSeq: number };
    readonly terminal: Protocol.Terminal;
  },
): LiveTerminalScreenReplay => {
  const generation =
    "generation" in input.terminal ? input.terminal.generation : 1;
  const resyncRequired = needsResync(output, input.after);
  const { chunks, resizes } = replayEntries(output, {
    ...(input.after === undefined ? {} : { after: input.after }),
    generation,
    resyncRequired,
  });
  return {
    ...replayViewports(output, input.terminal),
    chunks,
    head: output.head,
    latestResizeSeq: output.resizeSeq,
    resizes,
    resyncRequired,
    truncated:
      effectiveScreenFloor(output) >
        generationFloor(state.policy, generation) || output.screenTruncated,
  };
};

const screenReplayOutput =
  (state: OutputState): LiveTerminalOutputService["screenReplay"] =>
  (terminal, after) =>
    Effect.sync(() => {
      const output = state.terminals.get(terminal.id);
      return output === undefined
        ? replayWithoutOutput(state, terminal, after)
        : replayWithOutput(state, output, {
            ...(after === undefined ? {} : { after }),
            terminal,
          });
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

const makeLiveMetadata = (state: OutputState) => ({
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
