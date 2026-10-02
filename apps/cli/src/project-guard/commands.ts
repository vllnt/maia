import * as Effect from "effect/Effect";

import {
  CliArgumentError,
  type CliServices,
  type CommandContext,
  type CommandEffect,
  writeNodeResult,
} from "../command-line/index.js";
import type { CliNodeEffect } from "../local-node/index.js";

import { readGuardConfirm, readGuardPreview, readGuardShow } from "./input.js";
import type { ProjectGuardResult } from "./output/index.js";

const run = <TInput>(
  operation: ((input: TInput) => CliNodeEffect<ProjectGuardResult>) | undefined,
  input: Effect.Effect<TInput, CliArgumentError, CliServices>,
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

/** `maia project guard show|preview|confirm`: a Project's Session fan-out guards. */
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
  if (action === "preview")
    return run(
      context.dependencies.previewProjectGuard,
      readGuardPreview(rest),
      context,
    );
  if (action === "confirm")
    return run(
      context.dependencies.confirmProjectGuard,
      readGuardConfirm(rest, context),
      context,
    );
  throw new CliArgumentError(
    "Usage: maia project guard show|preview|confirm. Use 'maia help project' for options.",
  );
};
