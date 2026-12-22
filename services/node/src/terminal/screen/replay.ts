import { Buffer } from "node:buffer";

import * as P from "@maiaos/protocol";
import { Effect } from "effect";

import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";

import type {
  ScreenReplayData,
  ScreenResizeEvent,
  ScreenViewport,
  SyncedScreen,
} from "./contracts.js";
import type { ScreenSidecarHandle, ScreenSidecarSnapshot } from "./sidecar.js";

export const validateViewport = (
  viewport: ScreenViewport,
): Effect.Effect<ScreenViewport, NodeRuntimeError> =>
  viewport.columns >= P.MIN_TERMINAL_COLUMNS &&
  viewport.columns <= P.MAX_TERMINAL_COLUMNS &&
  viewport.rows >= P.MIN_TERMINAL_ROWS &&
  viewport.rows <= P.MAX_TERMINAL_ROWS
    ? Effect.succeed(viewport)
    : Effect.fail(
        makeNodeRuntimeError(
          "frame_invalid",
          "The terminal viewport dimensions are outside 2..500 columns by 2..300 rows.",
          false,
        ),
      );

type ReplayAction =
  | { readonly bytes: Uint8Array; readonly kind: "feed" }
  | { readonly kind: "resize"; readonly viewport: ScreenViewport };

const interleaveActions = (
  chunks: ScreenReplayData["chunks"],
  resizes: readonly ScreenResizeEvent[],
): readonly ReplayAction[] => {
  const actions: ReplayAction[] = [];
  let resizeIndex = 0;
  const pushThrough = (cursor: bigint): void => {
    const next = resizes[resizeIndex];
    if (next === undefined || next.afterCursor > cursor) return;
    actions.push({ kind: "resize", viewport: next.viewport });
    resizeIndex += 1;
    pushThrough(cursor);
  };
  if (chunks[0] !== undefined) pushThrough(chunks[0].cursor - 1n);
  chunks.forEach((chunk) => {
    actions.push({ bytes: chunk.bytes, kind: "feed" });
    pushThrough(chunk.cursor);
  });
  resizes.slice(resizeIndex).forEach((event) => {
    actions.push({ kind: "resize", viewport: event.viewport });
  });
  return actions;
};

const resizeIfChanged = (
  sidecar: ScreenSidecarHandle,
  terminalId: string,
  state: { readonly current: ScreenViewport; readonly next: ScreenViewport },
): Effect.Effect<ScreenViewport, NodeRuntimeError> =>
  validateViewport(state.next).pipe(
    Effect.flatMap((next) =>
      next.columns === state.current.columns && next.rows === state.current.rows
        ? Effect.succeed(state.current)
        : sidecar
            .send({
              cols: next.columns,
              id: terminalId,
              op: "resize",
              rows: next.rows,
            })
            .pipe(Effect.as(next)),
    ),
  );

const applyInterleaved = (
  sidecar: ScreenSidecarHandle,
  terminalId: string,
  input: {
    readonly chunks: ScreenReplayData["chunks"];
    readonly current: ScreenViewport;
    readonly resizes: readonly ScreenResizeEvent[];
  },
) =>
  Effect.reduce(
    interleaveActions(input.chunks, input.resizes),
    () => input.current,
    (viewport, action) =>
      action.kind === "resize"
        ? resizeIfChanged(sidecar, terminalId, {
            current: viewport,
            next: action.viewport,
          })
        : sidecar
            .send({
              dataBase64: Buffer.from(action.bytes).toString("base64"),
              id: terminalId,
              op: "feed",
            })
            .pipe(Effect.as(viewport)),
  );

type ReplayInput = {
  readonly cached?: SyncedScreen;
  readonly replay: ScreenReplayData;
};

export const replayIntoSidecar = Effect.fn("TerminalScreen.replayIntoSidecar")(
  function* (
    sidecar: ScreenSidecarHandle,
    terminal: P.LiveTerminalSession,
    input: ReplayInput,
  ) {
    const { cached, replay } = input;
    const fullResync = cached === undefined || replay.resyncRequired;
    const targetViewport = replay.headViewport ?? terminal.viewport;
    const base = fullResync
      ? yield* validateViewport(replay.initialViewport ?? targetViewport)
      : { columns: cached.cols, rows: cached.rows };
    if (fullResync) {
      yield* sidecar.send({
        cols: base.columns,
        id: terminal.id,
        op: "open",
        rows: base.rows,
      });
    }
    const after = yield* applyInterleaved(sidecar, terminal.id, {
      chunks: replay.chunks,
      current: base,
      resizes: replay.resizes,
    });
    yield* resizeIfChanged(sidecar, terminal.id, {
      current: after,
      next: targetViewport,
    });
    return fullResync ? replay.truncated : cached.truncated || replay.truncated;
  },
);

export const decodeSnapshot = (
  snapshot: ScreenSidecarSnapshot | undefined,
  meta: {
    readonly cursorSeq: string;
    readonly terminalId: string;
    readonly truncated: boolean;
  },
) =>
  snapshot === undefined
    ? Effect.fail(
        makeNodeRuntimeError(
          "transport_failed",
          "The maia-screen sidecar returned an empty snapshot.",
          true,
        ),
      )
    : Effect.try({
        catch: (error) =>
          asNodeRuntimeError(
            error,
            "frame_invalid",
            "The terminal screen snapshot failed protocol validation.",
          ),
        try: () =>
          P.terminalScreenResultSchema.parse({
            ...snapshot,
            ...meta,
            method: "terminal.screen",
          }),
      });
