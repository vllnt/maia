import { Effect } from "effect";

import { resolveHarnessExecutable } from "../harness/installed/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";

const unavailable = (): NodeRuntimeError =>
  makeNodeRuntimeError(
    "resource_not_found",
    "No executable maia was found on the Node's PATH for the maia-agent integration.",
  );

/**
 * The real path of the `maia` executable a maia-agent integration plans
 * against: the first `maia` on the Node's PATH, followed to one regular,
 * non-empty executable file. A blocked first match never falls through to a
 * later one. Sessions launch it as `maia agent --rpc` (D-447).
 */
export const resolveMaiaAgentExecutable = Effect.fn(
  "IntegrationAuthorization.resolveMaiaAgentExecutable",
)(function* (pathValue: string): Effect.fn.Return<string, NodeRuntimeError> {
  const resolution = yield* resolveHarnessExecutable(
    { executableNames: ["maia"] },
    pathValue,
  );
  if (
    resolution.state !== "resolved" ||
    resolution.executable.sizeBytes === "0"
  )
    return yield* Effect.fail(unavailable());
  return resolution.executable.path;
});
