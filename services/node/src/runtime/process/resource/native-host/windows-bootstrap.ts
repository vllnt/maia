import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";

import { Effect, Stream } from "effect";

import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../errors/index.js";

import type {
  NativeProcessHostBootstrap,
  NativeProcessHostHelperExit,
  NativeProcessHostTransport,
} from "./contract/index.js";

const transportError = (message: string): NodeRuntimeError =>
  makeNodeRuntimeError("transport_failed", message);

const observeInputError = (): void => {
  // The write callback owns typed pipe failures during shutdown races.
};

const helperExit = (
  child: ChildProcessWithoutNullStreams,
): Effect.Effect<NativeProcessHostHelperExit, NodeRuntimeError> =>
  Effect.callback((resume) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resume(
        Effect.succeed({ code: child.exitCode, signal: child.signalCode }),
      );
      return;
    }
    const onError = (): void => {
      child.off("error", onError);
      child.off("exit", onExit);
      resume(Effect.fail(transportError("Windows process host failed.")));
    };
    const onExit = (code: null | number, signal: null | string): void => {
      child.off("error", onError);
      child.off("exit", onExit);
      resume(Effect.succeed({ code, signal }));
    };
    child.once("error", onError);
    child.once("exit", onExit);
    return Effect.sync(() => {
      child.off("error", onError);
      child.off("exit", onExit);
    });
  });

const writeHelper = (
  child: ChildProcessWithoutNullStreams,
  bytes: Uint8Array,
): Effect.Effect<void, NodeRuntimeError> =>
  Effect.callback((resume) => {
    child.stdin.write(Buffer.from(bytes), (error) => {
      resume(
        error === null || error === undefined
          ? Effect.void
          : Effect.fail(transportError("Windows process-host write failed.")),
      );
    });
  });

const helperTransport = (
  child: ChildProcessWithoutNullStreams,
): NativeProcessHostTransport => ({
  abortHelper: Effect.sync(() => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL");
    }
  }),
  closeInput: Effect.sync(() => {
    if (!child.stdin.destroyed && !child.stdin.writableEnded) child.stdin.end();
  }),
  containment: Effect.succeed({ kind: "windows_job" }),
  exit: helperExit(child),
  read: Stream.fromAsyncIterable(child.stdout, (error) =>
    asNodeRuntimeError(
      error,
      "transport_failed",
      "The Windows process-host output failed.",
    ),
  ),
  write: (bytes) => writeHelper(child, bytes),
});

const stopHelper = (child: ChildProcessWithoutNullStreams): void => {
  if (child.exitCode === null && child.signalCode === null) {
    child.kill("SIGKILL");
  }
};

const detachSpawnListeners = (
  child: ChildProcessWithoutNullStreams,
  onError: () => void,
  onSpawn: () => void,
): void => {
  child.off("error", onError);
  child.off("spawn", onSpawn);
};

const spawnHelper = (
  path: string,
): Effect.Effect<ChildProcessWithoutNullStreams, NodeRuntimeError> =>
  Effect.callback((resume) => {
    const child = spawn(path, [], {
      env: {},
      shell: false,
      stdio: ["pipe", "pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    child.stdin.on("error", observeInputError);
    const onError = (): void => {
      detachSpawnListeners(child, onError, onSpawn);
      resume(
        Effect.fail(transportError("Windows process host failed to spawn.")),
      );
    };
    const onSpawn = (): void => {
      detachSpawnListeners(child, onError, onSpawn);
      resume(Effect.succeed(child));
    };
    child.once("error", onError);
    child.once("spawn", onSpawn);
    return Effect.sync(() => {
      detachSpawnListeners(child, onError, onSpawn);
      stopHelper(child);
    });
  });

export const makeWindowsNativeProcessHostBootstrap = (
  observeForTest?: (child: ChildProcessWithoutNullStreams) => void,
): NativeProcessHostBootstrap => ({
  open: (artifact) =>
    Effect.acquireRelease(
      spawnHelper(artifact.path).pipe(
        Effect.tap((child) => Effect.sync(() => observeForTest?.(child))),
      ),
      (child) =>
        Effect.sync(() => {
          child.stdin.destroy();
          child.stdout.destroy();
          child.stderr.destroy();
          stopHelper(child);
        }),
    ).pipe(Effect.map(helperTransport)),
});
