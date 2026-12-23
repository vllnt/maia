import type { ChildProcessByStdio } from "node:child_process";
import type { Readable, Writable } from "node:stream";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../../errors/index.js";

export type PosixHelper = ChildProcessByStdio<Writable, Readable, null>;

export const bootstrapError = (message: string): NodeRuntimeError =>
  makeNodeRuntimeError("transport_failed", message);

// Node Writable streams emit an `error` event and invoke the write callback.
// The callback below owns the typed transport failure; this
// listener prevents the duplicate EPIPE event from escaping Effect as an
// uncaught exception when the helper wins a shutdown race.
export const observeHelperInputError = (): void => undefined;

export const removeSpawnListeners = (
  child: PosixHelper,
  onError: () => void,
  onSpawn: () => void,
): void => {
  child.off("error", onError);
  child.off("spawn", onSpawn);
};

export const killHelper = (child: PosixHelper): void => {
  if (child.exitCode === null && child.signalCode === null) {
    child.kill("SIGKILL");
  }
};
