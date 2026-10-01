import {
  CliArgumentError,
  type CommandContext,
  requireNoArguments,
  writeCurrentContextResult,
} from "../command-line/index.js";

export const runContextCommand = (
  tokens: readonly string[],
  context: CommandContext,
): Promise<number> => {
  const [subcommand, ...rest] = tokens;
  if (subcommand !== "show") {
    throw new CliArgumentError("Usage: maia context show");
  }
  const attached = rest.length === 1 && rest[0] === "--attached";
  if (!attached) requireNoArguments(rest, "Context show");
  const operation = attached
    ? context.dependencies.showAttachedCurrentContext
    : context.dependencies.showCurrentContext;
  if (operation === undefined) {
    throw new CliArgumentError("Attached context is unavailable.");
  }
  return operation().then((result) =>
    writeCurrentContextResult(result, context),
  );
};
