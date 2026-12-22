import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import type * as P from "@maiaos/protocol";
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
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";

import type {
  ScreenReplayData,
  ScreenReplaySource,
  ServiceRuntime,
  TerminalScreenService,
} from "./contracts.js";
import {
  decodeSnapshot,
  replayIntoSidecar,
  validateViewport,
} from "./replay.js";
import {
  type ScreenSidecarHandle,
  type ScreenSidecarOptions,
  spawnScreenSidecar,
} from "./sidecar.js";
import { startSweeper, teardownRuntime } from "./sweep.js";

const isTransientError = (error: NodeRuntimeError): boolean =>
  (error.code === "transport_failed" && error.retryable) ||
  error.code === "deadline_exceeded";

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

export type {
  ScreenReplayData,
  ScreenReplaySource,
  ScreenResizeEvent,
  ScreenViewport,
  TerminalScreenService,
} from "./contracts.js";
export { SCREEN_IDLE_EVICT_MS } from "./sweep.js";
