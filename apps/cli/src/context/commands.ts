import {
  CliArgumentError,
  requireNoArguments,
} from "../command-line/arguments.js";
import type { CommandContext } from "../command-line/context.js";
import { writeCurrentContextResult } from "../command-line/output.js";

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
