import type { ProtocolError } from "@maiaos/sdk";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";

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
        : Effect.sync(() => reportError(createUnavailableError(), context)),
    ),
  );
