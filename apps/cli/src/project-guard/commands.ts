import * as Effect from "effect/Effect";

import {
  CliArgumentError,
  type CliServices,
  type CommandContext,
  type CommandEffect,
  writeNodeResult,
} from "../command-line/index.js";
import type { CliNodeEffect } from "../local-node/index.js";

import { readGuardSet, readGuardShow } from "./input.js";
import type { ProjectGuardResult } from "./output/index.js";

const run = <TInput>(
  operation: ((input: TInput) => CliNodeEffect<ProjectGuardResult>) | undefined,
  input: Effect.Effect<TInput, never, CliServices>,
  context: CommandContext,
): CommandEffect => {
  if (operation === undefined)
    return Effect.die(new Error("Missing Project guard client."));
  return input.pipe(
    Effect.flatMap(operation),
    Effect.map((result) =>
      writeNodeResult(result, context, (value) => ({
        command: value.method,
        result: value,
      })),
    ),
  );
};

/** `maia project guard show|set`: a Project's Session fan-out guards. */
export const runProjectGuardCommand = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => {
  const [action, ...rest] = tokens;
  if (action === "show")
    return run(
      context.dependencies.showProjectGuard,
      readGuardShow(rest),
      context,
    );
  if (action === "set")
    return run(
      context.dependencies.setProjectGuard,
      readGuardSet(rest),
      context,
    );
  throw new CliArgumentError(
    "Usage: maia project guard show|set. Use 'maia help project' for options.",
  );
};
