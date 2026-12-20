import { lstat } from "node:fs/promises";

import { Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../../errors/index.js";

import type { NativeProcessHostArtifactLease } from "./artifact.js";

const identityChanged = (): NodeRuntimeError =>
  makeNodeRuntimeError(
    "transport_failed",
    "The native process-host artifact identity changed.",
  );

/** Fails unless the file at the lease's path is still the file the lease opened. */
export const verifyArtifactBinding = (
  artifact: NativeProcessHostArtifactLease,
): Effect.Effect<void, NodeRuntimeError> =>
  Effect.tryPromise({
    catch: identityChanged,
    try: () => lstat(artifact.path, { bigint: true }),
  }).pipe(
    Effect.filterOrFail(
      (metadata) =>
        metadata.ctimeNs === artifact.changedAtNanoseconds &&
        metadata.dev === artifact.device &&
        metadata.ino === artifact.inode &&
        metadata.mtimeNs === artifact.modifiedAtNanoseconds &&
        metadata.size === artifact.size,
      identityChanged,
    ),
    Effect.asVoid,
  );
