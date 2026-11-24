import { Buffer } from "node:buffer";

import {
  MAX_TERMINAL_DURABLE_SCROLLBACK_BYTES_GLOBAL,
  MAX_TERMINAL_OUTPUT_CHUNK_BYTES,
  MAX_TERMINAL_SCROLLBACK_BYTES,
  MAX_TERMINAL_SCROLLBACK_LINES,
  type Terminal,
  terminalChunkSchema,
  type TerminalReadParameters,
  terminalReadParametersSchema,
  type TerminalReadResult,
  terminalReadResultSchema,
} from "@maiaos/protocol";
import { DateTime, Effect, type Scope } from "effect";

import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";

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
  globalBytes: MAX_TERMINAL_DURABLE_SCROLLBACK_BYTES_GLOBAL,
  globalChunks: 131_072,
  terminalBytes: MAX_TERMINAL_SCROLLBACK_BYTES,
  terminalChunks: 50_000,
  terminalLines: MAX_TERMINAL_SCROLLBACK_LINES,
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

/**
 * One terminal's chunks, held from `start`, oldest first; eviction empties
 * their slots at once. The buffer lost every cursor up to `lostThrough`: it
 * evicted them, or an earlier Node process issued them.
 */
type TerminalOutput = {
  appendedBytes: number;
  appendedLines: number;
  readonly chunks: (OutputChunk | undefined)[];
  head: bigint;
  lostThrough: bigint;
  start: number;
};

type OutputState = {
  order: number;
  readonly policy: LiveTerminalOutputPolicy;
  retainedBytes: number;
  retainedChunks: number;
  readonly terminals: Map<string, TerminalOutput>;
};

export type LiveTerminalOutputChunk = {
  readonly bytes: Uint8Array;
  readonly generation: number;
  readonly terminalId: string;
};

export type LiveTerminalOutputService = {
  /** Records one output chunk, evicting the oldest output past the bounds. */
  readonly append: (
    chunk: LiveTerminalOutputChunk,
  ) => Effect.Effect<void, NodeRuntimeError>;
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
    terminal: Terminal,
    parameters: TerminalReadParameters,
  ) => Effect.Effect<TerminalReadResult, NodeRuntimeError>;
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
    head: startCursor,
    lostThrough: startCursor,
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
  evictOverTerminalBounds(state, output);
  evictOverGlobalBounds(state);
};

const pieces = (bytes: Uint8Array): readonly Uint8Array[] =>
  Array.from(
    { length: Math.ceil(bytes.byteLength / MAX_TERMINAL_OUTPUT_CHUNK_BYTES) },
    (_, index) =>
      bytes.subarray(
        index * MAX_TERMINAL_OUTPUT_CHUNK_BYTES,
        (index + 1) * MAX_TERMINAL_OUTPUT_CHUNK_BYTES,
      ),
  );

const openOutput =
  (state: OutputState): LiveTerminalOutputService["open"] =>
  (terminalId, generation, earlierCursors) =>
    earlierCursors >= state.policy.generationCursors
      ? Effect.fail(generationSaturated())
      : Effect.suspend(() =>
          enterGeneration(
            state,
            terminalOutput(
              state,
              terminalId,
              generationFloor(state.policy, generation) + earlierCursors,
            ),
            { count: 0, generation },
          ),
        );

const appendOutput = (state: OutputState) =>
  Effect.fn("LiveTerminalOutput.append")(function* (
    chunk: LiveTerminalOutputChunk,
  ) {
    const recordedAt = DateTime.formatIso(yield* DateTime.now);
    const parts = pieces(chunk.bytes);
    const { generation, terminalId } = chunk;
    const output = terminalOutput(
      state,
      terminalId,
      generationFloor(state.policy, generation),
    );
    yield* enterGeneration(state, output, { count: parts.length, generation });
    parts.forEach((bytes) => {
      appendPiece(state, output, { bytes, generation, recordedAt });
    });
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
  terminal: Terminal,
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

const projectChunk = (terminal: Terminal, chunk: OutputChunk) =>
  terminalChunkSchema.parse({
    bytesBase64: Buffer.from(chunk.bytes).toString("base64"),
    capability: "capability" in terminal ? terminal.capability : undefined,
    cursor: chunk.cursor.toString(),
    generation: chunk.generation,
    recordedAt: chunk.recordedAt,
    schemaVersion: "maia.terminal-observer-event/v1alpha1",
    terminalId: terminal.id,
  });

/** A page after a lost cursor starts at the oldest held chunk and says so. */
const projectPage = (
  terminal: Terminal,
  source: { readonly output?: TerminalOutput; readonly view: OutputView },
  parameters: TerminalReadParameters,
): TerminalReadResult => {
  const after = BigInt(parameters.afterChunkCursor);
  const rows = chunksAfter(source.output, after, parameters.limit + 1);
  const visible = rows.slice(0, parameters.limit);
  const last = visible.at(-1);
  const oldest = rows[0]?.cursor ?? source.view.head;
  return terminalReadResultSchema.parse({
    ...(after < source.view.lostThrough
      ? {
          gap: {
            oldestAvailableCursor: oldest.toString(),
            reason: "cursor_expired",
            recovery: "resync-required",
          },
        }
      : {}),
    headChunkCursor: source.view.head.toString(),
    items: visible.map((chunk) => projectChunk(terminal, chunk)),
    method: "terminal.read",
    ...(rows.length > parameters.limit && last !== undefined
      ? { nextChunkCursor: last.cursor.toString() }
      : {}),
    terminalId: terminal.id,
  });
};

const parseReadParameters = (parameters: TerminalReadParameters) =>
  Effect.try({
    catch: (error) =>
      asNodeRuntimeError(
        error,
        "frame_invalid",
        "The terminal read parameters are invalid.",
      ),
    try: () => terminalReadParametersSchema.parse(parameters),
  });

/**
 * A page of the output this Node process holds. A cursor whose following
 * output the buffer evicted, or an earlier Node process held, gets a
 * `cursor_expired` gap; a cursor past the head is a conflict.
 */
const readOutput = (state: OutputState) =>
  Effect.fn("LiveTerminalOutput.read")(function* (
    terminal: Terminal,
    rawParameters: TerminalReadParameters,
  ) {
    const parameters = yield* parseReadParameters(rawParameters);
    const output = state.terminals.get(terminal.id);
    const view = output ?? viewWithoutOutput(state.policy, terminal);
    if (BigInt(parameters.afterChunkCursor) > view.head) {
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "storage_conflict",
          "The terminal chunk cursor is ahead of the terminal output head.",
        ),
      );
    }
    return yield* Effect.try({
      catch: (error) =>
        asNodeRuntimeError(
          error,
          "storage_failed",
          "The terminal output page could not be projected.",
        ),
      try: () => projectPage(terminal, { output, view }, parameters),
    });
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
    };
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        state.terminals.clear();
      }),
    );
    return {
      append: appendOutput(state),
      open: openOutput(state),
      read: readOutput(state),
    };
  },
);
