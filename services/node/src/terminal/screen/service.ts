import { Buffer } from "node:buffer";

import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import * as P from "@maiaos/protocol";
import {
  Clock,
  Context,
  Effect,
  FileSystem,
  Layer,
  Path,
  type Scope,
  Semaphore,
} from "effect";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";

import {
  type ScreenSidecarHandle,
  type ScreenSidecarOptions,
  type ScreenSidecarSnapshot,
  spawnScreenSidecar,
} from "./sidecar.js";

export const SCREEN_IDLE_EVICT_MS = 300_000;
export const SCREEN_IDLE_SWEEP_MS = 60_000;

export type ScreenViewport = {
  readonly columns: number;
  readonly rows: number;
};

export type ScreenResizeEvent = {
  readonly afterCursor: bigint;
  readonly generation: number;
  readonly seq: number;
  readonly viewport: ScreenViewport;
};

export type ScreenReplayData = {
  readonly chunks: readonly {
    readonly bytes: Uint8Array;
    readonly cursor: bigint;
  }[];
  readonly head: bigint;
  readonly initialViewport?: ScreenViewport;
  readonly latestResizeSeq: number;
  readonly resizes: readonly ScreenResizeEvent[];
  readonly resyncRequired: boolean;
  readonly truncated: boolean;
};

export type ScreenReplaySource = {
  readonly screenReplay: (
    terminal: P.Terminal,
    after?: { readonly cursor: bigint; readonly resizeSeq: number },
  ) => Effect.Effect<ScreenReplayData>;
};

export type TerminalScreenService = {
  readonly evict: (terminalId: string) => Effect.Effect<void>;
  readonly snapshot: (
    terminal: P.Terminal,
    output: ScreenReplaySource,
  ) => Effect.Effect<P.TerminalScreenResult, NodeRuntimeError>;
};

export class TerminalScreen extends Context.Service<
  TerminalScreen,
  TerminalScreenService
>()("@maiaos/node/terminal/TerminalScreen") {}

type SyncedScreen = {
  cols: number;
  cursor: bigint;
  generation: number;
  lastAccessMs: number;
  resizeSeq: number;
  rows: number;
  truncated: boolean;
};

type ServiceRuntime = {
  active?: ScreenSidecarHandle;
  readonly fileSystem: FileSystem.FileSystem;
  readonly mutex: Semaphore.Semaphore;
  readonly options: ScreenSidecarOptions;
  readonly path: Path.Path;
  readonly scope: Scope.Scope;
  readonly spawner: ChildProcessSpawner["Service"];
  sweeperRunning: boolean;
  readonly synced: Map<string, SyncedScreen>;
};

const validateViewport = (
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

const isTransientSidecarError = (error: NodeRuntimeError): boolean =>
  (error.code === "transport_failed" && error.retryable) ||
  error.code === "deadline_exceeded";

type ReplayAction =
  | { readonly bytes: Uint8Array; readonly kind: "feed" }
  | { readonly kind: "resize"; readonly viewport: ScreenViewport };

const interleaveActions = (
  chunks: readonly { readonly bytes: Uint8Array; readonly cursor: bigint }[],
  resizes: readonly ScreenResizeEvent[],
): readonly ReplayAction[] => {
  const actions: ReplayAction[] = [];
  let resizeIndex = 0;
  const pushResizesThrough = (cursor: bigint): void => {
    const next = resizes[resizeIndex];
    if (next === undefined || next.afterCursor > cursor) return;
    actions.push({ kind: "resize", viewport: next.viewport });
    resizeIndex += 1;
    pushResizesThrough(cursor);
  };
  const firstChunk = chunks[0];
  if (firstChunk !== undefined) pushResizesThrough(firstChunk.cursor - 1n);
  chunks.forEach((chunk) => {
    actions.push({ bytes: chunk.bytes, kind: "feed" });
    pushResizesThrough(chunk.cursor);
  });
  resizes.slice(resizeIndex).forEach((event) => {
    actions.push({ kind: "resize", viewport: event.viewport });
  });
  return actions;
};

const applyResizeIfChanged = (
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
    readonly chunks: readonly {
      readonly bytes: Uint8Array;
      readonly cursor: bigint;
    }[];
    readonly current: ScreenViewport;
    readonly resizes: readonly ScreenResizeEvent[];
  },
): Effect.Effect<ScreenViewport, NodeRuntimeError> =>
  Effect.reduce(
    interleaveActions(input.chunks, input.resizes),
    () => input.current,
    (viewport, action) =>
      action.kind === "resize"
        ? applyResizeIfChanged(sidecar, terminalId, {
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

const teardownRuntime = (runtime: ServiceRuntime): Effect.Effect<void> =>
  Effect.uninterruptible(
    Effect.suspend(() => {
      const handle = runtime.active;
      runtime.active = undefined;
      runtime.synced.clear();
      return handle === undefined ? Effect.void : handle.close;
    }),
  );

const evictExpiredIds = (
  runtime: ServiceRuntime,
  ids: readonly string[],
): Effect.Effect<boolean> =>
  Effect.reduce(
    ids,
    () => true,
    (ok, id) => {
      if (!ok) return Effect.succeed(false);
      runtime.synced.delete(id);
      if (runtime.active === undefined) return Effect.succeed(false);
      return Effect.result(runtime.active.send({ id, op: "evict" })).pipe(
        Effect.flatMap((result) =>
          result._tag === "Failure"
            ? teardownRuntime(runtime).pipe(Effect.as(false))
            : Effect.succeed(true),
        ),
      );
    },
  );

const sweepIdleOnce = (runtime: ServiceRuntime): Effect.Effect<boolean> =>
  runtime.mutex.withPermit(
    Effect.gen(function* () {
      if (runtime.active === undefined) return false;
      const now = yield* Clock.currentTimeMillis;
      const expired = [...runtime.synced.entries()]
        .filter(([, entry]) => now - entry.lastAccessMs >= SCREEN_IDLE_EVICT_MS)
        .map(([id]) => id);
      const ok = yield* evictExpiredIds(runtime, expired);
      if (!ok) return false;
      if (runtime.synced.size === 0) {
        yield* teardownRuntime(runtime);
        return false;
      }
      return true;
    }),
  );

const sweepLoop = (runtime: ServiceRuntime): Effect.Effect<void> =>
  Effect.sleep(SCREEN_IDLE_SWEEP_MS).pipe(
    Effect.andThen(sweepIdleOnce(runtime)),
    Effect.flatMap((keepGoing) =>
      keepGoing ? sweepLoop(runtime) : Effect.void,
    ),
  );

const startSweeper = (runtime: ServiceRuntime): Effect.Effect<void> =>
  Effect.suspend(() => {
    if (runtime.sweeperRunning) return Effect.void;
    runtime.sweeperRunning = true;
    return sweepLoop(runtime).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          runtime.sweeperRunning = false;
        }),
      ),
      Effect.forkIn(runtime.scope),
      Effect.asVoid,
    );
  });

const ensureSidecar = (
  runtime: ServiceRuntime,
): Effect.Effect<ScreenSidecarHandle, NodeRuntimeError> =>
  runtime.active === undefined
    ? spawnScreenSidecar(runtime.options).pipe(
        Effect.provideService(ChildProcessSpawner, runtime.spawner),
        Effect.provideService(FileSystem.FileSystem, runtime.fileSystem),
        Effect.provideService(Path.Path, runtime.path),
        Effect.tap((handle) =>
          Effect.sync(() => {
            runtime.active = handle;
          }).pipe(Effect.andThen(startSweeper(runtime))),
        ),
      )
    : Effect.succeed(runtime.active);

const openIfResync = (
  sidecar: ScreenSidecarHandle,
  input: {
    readonly fullResync: boolean;
    readonly terminalId: string;
    readonly viewport: ScreenViewport;
  },
) =>
  input.fullResync
    ? sidecar.send({
        cols: input.viewport.columns,
        id: input.terminalId,
        op: "open",
        rows: input.viewport.rows,
      })
    : Effect.void;

type ReplaySidecarInput = {
  readonly cached?: SyncedScreen;
  readonly replay: ScreenReplayData;
};

const initialReplayViewport = (
  terminal: P.LiveTerminalSession,
  input: ReplaySidecarInput,
  fullResync: boolean,
) =>
  fullResync
    ? validateViewport(input.replay.initialViewport ?? terminal.viewport)
    : Effect.succeed({
        columns: input.cached?.cols ?? terminal.viewport.columns,
        rows: input.cached?.rows ?? terminal.viewport.rows,
      });

const replayIntoSidecar = Effect.fn("TerminalScreen.replayIntoSidecar")(
  function* (
    sidecar: ScreenSidecarHandle,
    terminal: P.LiveTerminalSession,
    input: ReplaySidecarInput,
  ) {
    const { cached, replay } = input;
    const fullResync = cached === undefined || replay.resyncRequired;
    const base = yield* initialReplayViewport(terminal, input, fullResync);
    yield* openIfResync(sidecar, {
      fullResync,
      terminalId: terminal.id,
      viewport: base,
    });
    const after = yield* applyInterleaved(sidecar, terminal.id, {
      chunks: replay.chunks,
      current: base,
      resizes: replay.resizes,
    });
    yield* applyResizeIfChanged(sidecar, terminal.id, {
      current: after,
      next: terminal.viewport,
    });
    return fullResync ? replay.truncated : cached.truncated || replay.truncated;
  },
);

const decodeProtocolSnapshot = (
  snapshot: ScreenSidecarSnapshot,
  meta: {
    readonly cursorSeq: string;
    readonly terminalId: string;
    readonly truncated: boolean;
  },
) =>
  Effect.try({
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

const requestSnapshot = Effect.fn("TerminalScreen.requestSnapshot")(function* (
  sidecar: ScreenSidecarHandle,
  terminalId: string,
) {
  const snapshot = yield* sidecar.send({ id: terminalId, op: "snapshot" });
  return snapshot === undefined
    ? yield* Effect.fail(
        makeNodeRuntimeError(
          "transport_failed",
          "The maia-screen sidecar returned an empty snapshot.",
          true,
        ),
      )
    : snapshot;
});

const recordSyncedSnapshot = (
  runtime: ServiceRuntime,
  terminal: P.LiveTerminalSession,
  input: {
    readonly now: number;
    readonly replay: ScreenReplayData;
    readonly snapshot: ScreenSidecarSnapshot;
    readonly truncated: boolean;
  },
): void => {
  runtime.synced.set(terminal.id, {
    cols: input.snapshot.cols,
    cursor: input.replay.head,
    generation: terminal.generation,
    lastAccessMs: input.now,
    resizeSeq: input.replay.latestResizeSeq,
    rows: input.snapshot.rowsCount,
    truncated: input.truncated,
  });
};

const syncAndSnapshot = Effect.fn("TerminalScreen.syncAndSnapshot")(function* (
  runtime: ServiceRuntime,
  terminal: P.LiveTerminalSession,
  output: ScreenReplaySource,
) {
  const sidecar = yield* ensureSidecar(runtime);
  const now = yield* Clock.currentTimeMillis;
  const existing = runtime.synced.get(terminal.id);
  const cached =
    existing?.generation === terminal.generation ? existing : undefined;
  const replay = yield* output.screenReplay(
    terminal,
    cached === undefined
      ? undefined
      : { cursor: cached.cursor, resizeSeq: cached.resizeSeq },
  );
  const truncated = yield* replayIntoSidecar(sidecar, terminal, {
    ...(cached === undefined ? {} : { cached }),
    replay,
  });
  const snapshot = yield* requestSnapshot(sidecar, terminal.id);
  recordSyncedSnapshot(runtime, terminal, { now, replay, snapshot, truncated });
  return yield* decodeProtocolSnapshot(snapshot, {
    cursorSeq: replay.head.toString(),
    terminalId: terminal.id,
    truncated,
  });
});

const runSnapshotTransaction = (
  runtime: ServiceRuntime,
  terminal: P.LiveTerminalSession,
  output: ScreenReplaySource,
) =>
  runtime.mutex.withPermit(
    syncAndSnapshot(runtime, terminal, output).pipe(
      Effect.onInterrupt(() => teardownRuntime(runtime)),
      Effect.catch((error) =>
        isTransientSidecarError(error)
          ? teardownRuntime(runtime).pipe(
              Effect.andThen(
                syncAndSnapshot(runtime, terminal, output).pipe(
                  Effect.onInterrupt(() => teardownRuntime(runtime)),
                  Effect.tapError(() => teardownRuntime(runtime)),
                ),
              ),
            )
          : teardownRuntime(runtime).pipe(Effect.andThen(Effect.fail(error))),
      ),
    ),
  );

const evictTerminal = (runtime: ServiceRuntime, terminalId: string) =>
  runtime.mutex.withPermit(
    Effect.gen(function* () {
      runtime.synced.delete(terminalId);
      if (runtime.active === undefined) return;
      const result = yield* Effect.result(
        runtime.active.send({ id: terminalId, op: "evict" }),
      );
      if (result._tag === "Failure" || runtime.synced.size === 0) {
        yield* teardownRuntime(runtime);
      }
    }),
  );

const snapshotTerminal = (
  runtime: ServiceRuntime,
  terminal: P.Terminal,
  output: ScreenReplaySource,
) =>
  "generation" in terminal
    ? validateViewport(terminal.viewport).pipe(
        Effect.andThen(runSnapshotTransaction(runtime, terminal, output)),
      )
    : Effect.fail(
        makeNodeRuntimeError(
          "command_not_implemented",
          "Terminal screen requires a live interactive terminal.",
          false,
        ),
      );

export const makeTerminalScreenService = Effect.fn("TerminalScreen.make")(
  function* (
    options: ScreenSidecarOptions = {},
  ): Effect.fn.Return<
    TerminalScreenService,
    never,
    ChildProcessSpawner | FileSystem.FileSystem | Path.Path | Scope.Scope
  > {
    const runtime: ServiceRuntime = {
      fileSystem: yield* FileSystem.FileSystem,
      mutex: yield* Semaphore.make(1),
      options,
      path: yield* Path.Path,
      scope: yield* Effect.scope,
      spawner: yield* ChildProcessSpawner,
      sweeperRunning: false,
      synced: new Map(),
    };
    yield* Effect.addFinalizer(() => teardownRuntime(runtime));
    return {
      evict: (terminalId) => evictTerminal(runtime, terminalId),
      snapshot: (terminal, output) =>
        snapshotTerminal(runtime, terminal, output),
    };
  },
);

const platformLayer = Layer.mergeAll(
  NodeFileSystem.layer,
  NodePath.layer,
  NodeChildProcessSpawner.layer.pipe(
    Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
  ),
);

export const makeNodeTerminalScreenService = (
  options: ScreenSidecarOptions = {},
): Effect.Effect<TerminalScreenService, never, Scope.Scope> =>
  makeTerminalScreenService(options).pipe(Effect.provide(platformLayer));

export const makeTerminalScreenLayer = (
  options: ScreenSidecarOptions = {},
): Layer.Layer<TerminalScreen> =>
  Layer.effect(TerminalScreen, makeTerminalScreenService(options)).pipe(
    Layer.provide(platformLayer),
  );
