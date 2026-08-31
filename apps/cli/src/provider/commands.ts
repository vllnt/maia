import {
  CliArgumentError,
  parseOptions,
  requirePositionals,
} from "../command-line/arguments.js";
import type { CommandContext } from "../command-line/context.js";
import { writeNodeResult } from "../command-line/output.js";

const runProviderList = async (
  tokens: readonly string[],
  context: CommandContext,
): Promise<number> => {
  const parsed = parseOptions(tokens, new Set());
  requirePositionals(parsed.positionals, 0, "maia provider list");
  const operation = context.dependencies.listProviderPools;
  if (operation === undefined) throw new Error("Missing provider client.");
  const result = await operation();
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
};

export const runProviderCommand = (
  tokens: readonly string[],
  context: CommandContext,
): Promise<number> => {
  const [subcommand, ...rest] = tokens;
  if (subcommand === "list") return runProviderList(rest, context);
  throw new CliArgumentError("Usage: maia provider list");
};
