import * as Effect from "effect/Effect";

import {
  cell,
  type CommandContext,
  type CommandEffect,
  formatRows,
  parseOptions,
  requirePositionals,
  tab,
  writeNodeResult,
} from "../command-line/index.js";

type ProviderPool = {
  readonly availableCredentialCount: number;
  readonly credentialCount: number;
  readonly default: boolean;
  readonly model: string;
  readonly poolId: string;
  readonly providerId: string;
};

type CliProviderPools = {
  readonly command: "provider.pool.list";
  readonly result: {
    readonly pools: readonly ProviderPool[];
    readonly releaseQualified: boolean;
  };
};

const formatPools = ({ result }: CliProviderPools): string =>
  formatRows(
    result.pools,
    (pool) =>
      tab([
        cell(pool.poolId),
        cell(pool.providerId),
        cell(pool.model),
        `${String(pool.availableCredentialCount)}/${String(pool.credentialCount)}`,
        pool.default ? "default" : "-",
      ]),
    {
      empty: "No model-provider pools.",
      headers: ["POOL", "PROVIDER", "MODEL", "CREDENTIALS", "DEFAULT"],
    },
  );

/** `maia provider pool list`. */
export const runProviderPoolList = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(tokens, new Set());
    requirePositionals(parsed.positionals, 0);
    const operation = context.dependencies.listProviderPools;
    if (operation === undefined)
      return yield* Effect.die(new Error("Missing provider client."));
    const result = yield* operation();
    return writeNodeResult(result, context, {
      toResult: (value): CliProviderPools => ({
        command: "provider.pool.list",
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
      }),
      toText: formatPools,
    });
  });
