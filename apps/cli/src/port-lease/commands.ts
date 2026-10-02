import * as Effect from "effect/Effect";

import {
  CliArgumentError,
  type CliServices,
  type CommandContext,
  type CommandEffect,
  writeNodeResult,
} from "../command-line/index.js";
import type { CliNodeEffect } from "../local-node/index.js";

import {
  readPortLease,
  readPortList,
  readPortRelease,
  readPortRenew,
} from "./input.js";
import type { PortLeaseCliResult } from "./output/index.js";

const run = <TInput>(
  operation: ((input: TInput) => CliNodeEffect<PortLeaseCliResult>) | undefined,
  input: Effect.Effect<TInput, never, CliServices>,
  context: CommandContext,
): CommandEffect => {
  if (operation === undefined)
    return Effect.die(new Error("Missing port lease client."));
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

type PortAction = (
  rest: readonly string[],
  context: CommandContext,
) => CommandEffect;

const actions: ReadonlyMap<string, PortAction> = new Map<string, PortAction>([
  [
    "lease",
    (rest, context) =>
      run(context.dependencies.acquirePortLease, readPortLease(rest), context),
  ],
  [
    "list",
    (rest, context) =>
      run(context.dependencies.listPortLeases, readPortList(rest), context),
  ],
  [
    "release",
    (rest, context) =>
      run(
        context.dependencies.releasePortLease,
        readPortRelease(rest),
        context,
      ),
  ],
  [
    "renew",
    (rest, context) =>
      run(context.dependencies.renewPortLease, readPortRenew(rest), context),
  ],
]);

/** `maia port lease|renew|release|list`: advisory TCP port leases. */
export const runPortCommand = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => {
  const [action = "", ...rest] = tokens;
  const selected = actions.get(action);
  if (selected === undefined)
    throw new CliArgumentError(
      "Usage: maia port lease|renew|release|list. Use 'maia help port' for options.",
    );
  return selected(rest, context);
};
