import type * as P from "@maiaos/protocol";
import type { Effect, FileSystem, Path, Scope, Semaphore } from "effect";
import type { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";

import type { ScreenSidecarHandle, ScreenSidecarOptions } from "./sidecar.js";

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

export type SyncedScreen = {
  cols: number;
  cursor: bigint;
  generation: number;
  lastAccessMs: number;
  resizeSeq: number;
  rows: number;
  truncated: boolean;
};

export type ServiceRuntime = {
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
