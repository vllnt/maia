import { type ProtocolError, protocolErrorSchema } from "@maiaos/sdk";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";

import {
  type CommandContext,
  type CommandEffect,
  LOCAL_NODE,
  reportError,
  requireNoArguments,
  writeNodeResult,
  writeSuccess,
} from "../command-line/index.js";
import { discoveryError, localNodeFoldersText } from "../local-node/index.js";

import { formatHumanStatus, projectStatusResult } from "./output/index.js";

/** A Node that gave no answer, as after a crash: `maia node start` starts it again. */
const createUnavailableError = (
  profile: string | undefined,
): ProtocolError => ({
  code: "node_unavailable",
  message: `The local Maia node is unavailable: start it with 'maia${profile === undefined ? "" : ` --profile ${profile}`} node start', then retry.`,
  retryable: true,
});

/**
 * A remote Node that `--node` names reports why nothing answered, or that no
 * Node has that name; a failed local discovery reports its reason and the
 * command to type.
 */
const unavailableError = (
  cause: Cause.Cause<unknown>,
  profile: string | undefined,
): ProtocolError => {
  const error = Cause.squash(cause);
  const remote = Predicate.hasProperty(error, "remoteError")
    ? protocolErrorSchema.safeParse(error.remoteError)
    : undefined;
  return remote?.success === true &&
    (remote.data.code === "node_unavailable" ||
      remote.data.code === "invalid_argument")
    ? remote.data
    : (discoveryError(error) ?? createUnavailableError(profile));
};

/** Reports a failed status read as an unavailable Node; an interrupt stays one. */
const reportUnavailable = (
  cause: Cause.Cause<unknown>,
  context: CommandContext,
) =>
  Cause.hasInterruptsOnly(cause)
    ? Effect.interrupt
    : Effect.sync(() =>
        reportError(unavailableError(cause, context.profile), context),
      );

/**
 * `maia node status`, and its shortcut `maia status`: JSON is the compact
 * projection, text the whole picture. Any failure to read or report status
 * is an unavailable Node (exit 69).
 */
export const runNodeStatus = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.suspend(() => {
    requireNoArguments(tokens, "Status");
    return context.dependencies.readStatus(true);
  }).pipe(
    Effect.flatMap((node) =>
      Effect.map(
        context.json ||
          (context.node !== undefined && context.node !== LOCAL_NODE)
          ? Effect.succeed("")
          : localNodeFoldersText(context.profile),
        (folders) => {
          writeSuccess(
            projectStatusResult(node),
            context,
            () => `${formatHumanStatus({ command: "status", node })}${folders}`,
          );
          return 0;
        },
      ),
    ),
    Effect.catchCause((cause) => reportUnavailable(cause, context)),
  );

/** Prints a one-time loopback URL that opens the Node's admin page. */
export const runNodeMonitor = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => {
  requireNoArguments(tokens, "Monitor");
  const create = context.dependencies.createMonitorBootstrap;
  return create === undefined
    ? Effect.die(new Error("No monitor."))
    : Effect.map(create(), (result) =>
        writeNodeResult(result, context, {
          toResult: (value) => ({ command: "monitor" as const, result: value }),
          toText: ({ result: value }) => `${value.url}\n`,
        }),
      );
};
