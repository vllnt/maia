import { Buffer } from "node:buffer";

import * as Protocol from "@maiaos/protocol";
import { Effect } from "effect";

import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
} from "../../../runtime/errors/index.js";

import {
  generationFloor,
  type LiveTerminalOutputPolicy,
  type LiveTerminalOutputService,
  type LiveTerminalOutputSnapshot,
  type LiveTerminalScreenReplay,
  lowerBound,
  type OutputChunk,
  type OutputState,
  type TerminalOutput,
} from "./retention.js";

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

export const readOutput =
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

export const snapshotOutput =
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

export const screenReplayOutput =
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
