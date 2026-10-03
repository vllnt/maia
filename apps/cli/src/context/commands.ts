import type { InvocationContextShowResult } from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import {
  CliArgumentError,
  type CommandContext,
  type CommandEffect,
  parseOptions,
  requirePositionals,
  writeNodeResult,
} from "../command-line/index.js";

const project = (value: InvocationContextShowResult) => ({
  actorId: value.actorId,
  allowedActions: value.allowedActions,
  command: "context.show" as const,
  contextRevision: value.contextRevision,
  ...(value.principal.kind === "session"
    ? { expiresAt: value.expiresAt, related: value.related }
    : {}),
  principal: value.principal,
});

/** `maia context show [--attached]`: the Node's context, or the attached Session's. */
export const runContextShow = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => {
  const parsed = parseOptions(tokens, new Set(), new Set(["--attached"]));
  requirePositionals(parsed.positionals, 0);
  const operation = parsed.flags.has("--attached")
    ? context.dependencies.showAttachedCurrentContext
    : context.dependencies.showCurrentContext;
  if (operation === undefined) {
    throw new CliArgumentError("Attached context is unavailable.");
  }
  return Effect.map(operation(), (result) =>
    writeNodeResult(result, context, {
      toResult: project,
      toText: (value) =>
        `${value.principal.kind}\t${value.principal.id}\t${value.actorId}\n`,
    }),
  );
};
