import * as Effect from "effect/Effect";

import {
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
import {
  formatPortLeaseResult,
  type PortLeaseCliResult,
} from "./output/index.js";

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
      writeNodeResult(result, context, {
        toResult: (value) => ({ command: value.method, result: value }),
        toText: formatPortLeaseResult,
      }),
    ),
  );
};

/** Leases free ports for one labelled purpose. */
export const runPortLeaseAcquire = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  run(context.dependencies.acquirePortLease, readPortLease(tokens), context);

/** `maia port lease list`. */
export const runPortLeaseList = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  run(context.dependencies.listPortLeases, readPortList(tokens), context);

/** `maia port lease release <lease-id>`. */
export const runPortLeaseRelease = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  run(context.dependencies.releasePortLease, readPortRelease(tokens), context);

/** `maia port lease renew <lease-id>`. */
export const runPortLeaseRenew = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  run(context.dependencies.renewPortLease, readPortRenew(tokens), context);
