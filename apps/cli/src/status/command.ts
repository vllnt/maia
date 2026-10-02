import { type ProtocolError, protocolErrorSchema } from "@maiaos/sdk";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";

import {
  type CommandContext,
  type CommandEffect,
  reportError,
  writeStatusResult,
} from "../command-line/index.js";

const createUnavailableError = (): ProtocolError => ({
  code: "node_unavailable",
  message:
    "The local Maia node is unavailable: start it with 'maia-node --desktop', or 'pnpm dev:node' in a dev worktree, then retry.",
  retryable: true,
});

/** A remote Node that `--node` names reports why nothing answered. */
const unavailableError = (cause: Cause.Cause<unknown>): ProtocolError => {
  const error = Cause.squash(cause);
  const remote = Predicate.hasProperty(error, "remoteError")
    ? protocolErrorSchema.safeParse(error.remoteError)
    : undefined;
  return remote?.success === true && remote.data.code === "node_unavailable"
    ? remote.data
    : createUnavailableError();
};

/** Any failure to read or report status is an unavailable Node (exit 69). */
export const runStatusCommand = (context: CommandContext): CommandEffect =>
  Effect.suspend(() => context.dependencies.readStatus()).pipe(
    Effect.flatMap((node) =>
      Effect.sync(() => {
        writeStatusResult(node, context);
        return 0;
      }),
    ),
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.sync(() => reportError(unavailableError(cause), context)),
    ),
  );
