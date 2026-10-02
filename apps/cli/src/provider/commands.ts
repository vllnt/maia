import * as Effect from "effect/Effect";

import {
  CliArgumentError,
  type CommandContext,
  type CommandEffect,
  parseOptions,
  requirePositionals,
  writeNodeResult,
} from "../command-line/index.js";

const runProviderList = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(tokens, new Set());
    requirePositionals(parsed.positionals, 0, "maia provider list");
    const operation = context.dependencies.listProviderPools;
    if (operation === undefined)
      return yield* Effect.die(new Error("Missing provider client."));
    const result = yield* operation();
    return writeNodeResult(result, context, (value) => ({
      command: "provider.list",
      result: {
        pools: value.pools.map((pool) => ({
          availableCredentialCount: pool.availableCredentialCount,
          credentialCount: pool.credentialCount,
          default: pool.default,
          model: pool.model,
          poolId: pool.poolId,
          providerId: pool.providerId,
        })),
        releaseQualified: value.releaseQualified,
      },
    }));
  });

export const runProviderCommand = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => {
  const [subcommand, ...rest] = tokens;
  if (subcommand === "list") return runProviderList(rest, context);
  throw new CliArgumentError("Usage: maia provider list");
};
