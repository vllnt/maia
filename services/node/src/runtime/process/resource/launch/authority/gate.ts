import type { ChildProcess } from "node:child_process";
import type { Readable } from "node:stream";

import { Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../../errors/index.js";
import type { RegisteredProcessResourceLaunchRequest } from "../../contract/index.js";
import type { LaunchLeaderIdentity } from "../../tree/index.js";

export type GatedProcess = {
  readonly acknowledgement: Readable;
  readonly child: ChildProcess;
};

const launchUnavailable = (): NodeRuntimeError =>
  makeNodeRuntimeError(
    "transport_failed",
    "Identity-bound managed process spawning is unavailable.",
  );

/**
 * Numeric PID/PGID signalling cannot bind the launch-gate child to the
 * identity later registered by Maia. Until an OS helper supplies that atomic
 * ownership, this internal gate fails before calling child_process.spawn.
 */
export const spawnGatedProcess = Effect.fn("ProcessLaunchGate.unavailable")(
  function* (
    _request: RegisteredProcessResourceLaunchRequest,
  ): Effect.fn.Return<GatedProcess, NodeRuntimeError> {
    return yield* Effect.fail(launchUnavailable());
  },
);

/** Kept as an explicit fail-closed seam for the future identity-bound helper. */
export const startRegisteredProcess = Effect.fn(
  "ProcessLaunchGate.releaseUnavailable",
)(function* (
  _gated: GatedProcess,
  _expectedIdentity: LaunchLeaderIdentity,
): Effect.fn.Return<void, NodeRuntimeError> {
  return yield* Effect.fail(launchUnavailable());
});
