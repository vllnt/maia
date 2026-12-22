import { EXECUTOR_IDS } from "@maiaos/protocol";
import { Effect } from "effect";

import { resolveHarnessExecutable } from "../../harness/installed/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";

/** The command each Pi RPC integration plans against (D-447); pi's command is its id. */
export const PI_RPC_COMMANDS = {
  [EXECUTOR_IDS.maiaAgent]: "maia",
  [EXECUTOR_IDS.pi]: EXECUTOR_IDS.pi,
} as const;

export type PiRpcIntegration = keyof typeof PI_RPC_COMMANDS;

const unavailable = (integration: PiRpcIntegration): NodeRuntimeError =>
  makeNodeRuntimeError(
    "resource_not_found",
    `No executable ${PI_RPC_COMMANDS[integration]} was found on the Node's PATH for the ${integration} integration.`,
  );

/**
 * The real path of the executable a Pi RPC integration plans against: the
 * first `maia` (maia-agent) or `pi` (pi) on the Node's PATH, followed to one
 * regular, non-empty executable file. A blocked first match never falls
 * through to a later one. Sessions launch `maia agent --rpc` or
 * `pi --mode rpc` (D-447).
 */
export const resolvePiRpcExecutable = Effect.fn(
  "IntegrationAuthorization.resolvePiRpcExecutable",
)(function* (
  integration: PiRpcIntegration,
  pathValue: string,
): Effect.fn.Return<string, NodeRuntimeError> {
  const resolution = yield* resolveHarnessExecutable(
    { executableNames: [PI_RPC_COMMANDS[integration]] },
    pathValue,
  );
  if (
    resolution.state !== "resolved" ||
    resolution.executable.sizeBytes === "0"
  )
    return yield* Effect.fail(unavailable(integration));
  return resolution.executable.path;
});
