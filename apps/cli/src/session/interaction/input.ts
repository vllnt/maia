import { Buffer } from "node:buffer";

import { Effect } from "effect";

import {
  CliArgumentError,
  type CommandContext,
  decodeJsonText,
  parseOptions,
  readPageSize,
  recoverStdin,
  requirePositionals,
} from "../../command-line/index.js";

export const invalidInteractionInput = () =>
  new CliArgumentError(
    "Invalid interaction input. Use 'maia help session interaction' for usage.",
  );
const stdinBounds = {
  label: "interaction input",
  maxBytes: 131_072,
  maxChunks: 32,
} as const;
const parseInput = (text: string): Effect.Effect<unknown, CliArgumentError> =>
  Buffer.byteLength(text, "utf8") > stdinBounds.maxBytes
    ? Effect.fail(invalidInteractionInput())
    : decodeJsonText(text, invalidInteractionInput);
const requireStdin = (tokens: readonly string[], context: CommandContext) => {
  const parsed = parseOptions(tokens, new Set(), new Set(["--input-stdin"]));
  requirePositionals(parsed.positionals, 0);
  if (!parsed.flags.has("--input-stdin") || context.io.stdin === undefined)
    throw invalidInteractionInput();
  return context.io.stdin;
};
export const readInteractionInput = (
  tokens: readonly string[],
  context: CommandContext,
) =>
  Effect.gen(function* () {
    const stdin = yield* Effect.try({
      catch: invalidInteractionInput,
      try: () => requireStdin(tokens, context),
    });
    const text = yield* recoverStdin(
      stdin(stdinBounds),
      invalidInteractionInput,
    );
    return yield* parseInput(text);
  });
export const readInteractionList = (tokens: readonly string[]) => {
  const parsed = parseOptions(
    tokens,
    new Set(["--after", "--limit", "--project", "--session", "--status"]),
  );
  requirePositionals(parsed.positionals, 0);
  const afterCursor = parsed.options.get("--after");
  const lifecycleStatus = parsed.options.get("--status");
  return {
    limit: readPageSize(parsed.options.get("--limit")),
    projectId: parsed.options.get("--project"),
    sessionId: parsed.options.get("--session"),
    ...(afterCursor === undefined ? {} : { afterCursor }),
    ...(lifecycleStatus === undefined ? {} : { lifecycleStatus }),
  };
};
export const readInteractionShow = (tokens: readonly string[]) => {
  const parsed = parseOptions(tokens, new Set());
  requirePositionals(parsed.positionals, 1);
  return { interactionId: parsed.positionals[0] };
};
