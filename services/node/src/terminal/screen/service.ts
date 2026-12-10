import { Buffer } from "node:buffer";

import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import * as P from "@maiaos/protocol";
import {
  Clock,
  Effect,
  Exit,
  FileSystem,
  Layer,
  Path,
  Scope,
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
  readonly headViewport?: ScreenViewport;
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

const isTransientError = (error: NodeRuntimeError): boolean =>
  (error.code === "transport_failed" && error.retryable) ||
  error.code === "deadline_exceeded";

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

const teardownRuntime = (runtime: ServiceRuntime): Effect.Effect<void> =>
  Effect.uninterruptible(
    Effect.suspend(() => {
      const handle = runtime.active;
      runtime.active = undefined;
      runtime.synced.clear();
      return handle === undefined ? Effect.void : handle.close;
    }),
  );

const evictExpired = (runtime: ServiceRuntime, ids: readonly string[]) =>
  Effect.reduce(
    ids,
    () => true,
    (ok, id) => {
      if (!ok || runtime.active === undefined) return Effect.succeed(false);
      runtime.synced.delete(id);
      return Effect.result(runtime.active.send({ id, op: "evict" })).pipe(
        Effect.flatMap((result) =>
          result._tag === "Failure"
            ? teardownRuntime(runtime).pipe(Effect.as(false))
            : Effect.succeed(true),
        ),
      );
    },
  );

const sweepIdleOnce = (
  runtime: ServiceRuntime,
): Effect.Effect<number | undefined> =>
  runtime.mutex.withPermit(
    Effect.gen(function* () {
      if (runtime.active === undefined) return;
      const now = yield* Clock.currentTimeMillis;
      const expired = [...runtime.synced.entries()]
        .filter(([, entry]) => now - entry.lastAccessMs >= SCREEN_IDLE_EVICT_MS)
        .map(([id]) => id);
      if (!(yield* evictExpired(runtime, expired))) return;
      if (runtime.synced.size === 0) {
        yield* teardownRuntime(runtime);
        return;
      }
      const earliest = Math.min(
        ...[...runtime.synced.values()].map((entry) => entry.lastAccessMs),
      );
      return Math.max(1, earliest + SCREEN_IDLE_EVICT_MS - now);
    }),
  );

const sweepLoop = (
  runtime: ServiceRuntime,
  delayMs: number,
): Effect.Effect<void> =>
  Effect.sleep(delayMs).pipe(
    Effect.andThen(sweepIdleOnce(runtime)),
    Effect.flatMap((next) =>
      next === undefined ? Effect.void : sweepLoop(runtime, next),
    ),
  );

const startSweeper = (runtime: ServiceRuntime): Effect.Effect<void> =>
  Effect.suspend(() => {
    if (runtime.sweeperRunning) return Effect.void;
    runtime.sweeperRunning = true;
    return sweepLoop(runtime, SCREEN_IDLE_EVICT_MS).pipe(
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
  Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      if (runtime.active !== undefined) return runtime.active;
      const childScope = yield* Scope.fork(runtime.scope, "sequential");
      const handle = yield* restore(
        spawnScreenSidecar(runtime.options, childScope).pipe(
          Effect.provideService(ChildProcessSpawner, runtime.spawner),
          Effect.provideService(FileSystem.FileSystem, runtime.fileSystem),
          Effect.provideService(Path.Path, runtime.path),
        ),
      ).pipe(
        Effect.onExit((exit) =>
          Exit.isFailure(exit)
            ? Scope.close(childScope, Exit.void)
            : Effect.void,
        ),
      );
      runtime.active = handle;
      yield* startSweeper(runtime);
      return handle;
    }),
  );

type ReplayInput = {
  readonly cached?: SyncedScreen;
  readonly replay: ScreenReplayData;
};

const replayIntoSidecar = Effect.fn("TerminalScreen.replayIntoSidecar")(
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

const decodeSnapshot = (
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

const recordSynced = (
  runtime: ServiceRuntime,
  terminal: P.LiveTerminalSession,
  entry: {
    readonly lastAccessMs: number;
    readonly parsed: P.TerminalScreenResult;
    readonly replay: ScreenReplayData;
    readonly truncated: boolean;
  },
) => {
  runtime.synced.set(terminal.id, {
    cols: entry.parsed.cols,
    cursor: entry.replay.head,
    generation: terminal.generation,
    lastAccessMs: entry.lastAccessMs,
    resizeSeq: entry.replay.latestResizeSeq,
    rows: entry.parsed.rowsCount,
    truncated: entry.truncated,
  });
};

const syncAndSnapshot = Effect.fn("TerminalScreen.syncAndSnapshot")(function* (
  runtime: ServiceRuntime,
  terminal: P.LiveTerminalSession,
  output: ScreenReplaySource,
) {
  const sidecar = yield* ensureSidecar(runtime);
  const lastAccessMs = yield* Clock.currentTimeMillis;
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
  const snapshot = yield* sidecar.send({ id: terminal.id, op: "snapshot" });
  const parsed = yield* decodeSnapshot(snapshot, {
    cursorSeq: replay.head.toString(),
    terminalId: terminal.id,
    truncated,
  });
  recordSynced(runtime, terminal, { lastAccessMs, parsed, replay, truncated });
  return parsed;
});

const runTransaction = (
  runtime: ServiceRuntime,
  terminal: P.LiveTerminalSession,
  output: ScreenReplaySource,
) =>
  runtime.mutex.withPermit(
    syncAndSnapshot(runtime, terminal, output).pipe(
      Effect.onInterrupt(() => teardownRuntime(runtime)),
      Effect.catch((error) =>
        isTransientError(error)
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
    }).pipe(Effect.onInterrupt(() => teardownRuntime(runtime))),
  );

const snapshotTerminal = (
  runtime: ServiceRuntime,
  terminal: P.Terminal,
  output: ScreenReplaySource,
) =>
  "generation" in terminal
    ? validateViewport(terminal.viewport).pipe(
        Effect.andThen(runTransaction(runtime, terminal, output)),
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
