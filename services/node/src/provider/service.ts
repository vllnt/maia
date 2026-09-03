import type { ProviderPoolListResult } from "@maiaos/protocol";
import {
  PROVIDER_SCHEMA_VERSION,
  providerPoolListResultSchema,
} from "@maiaos/protocol";
import { DateTime, Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors.js";

import {
  providerCredentialIsLeaseEligible,
  type ProviderCredentialLeaseAuthority,
} from "./lease-authority.js";
import type { PrivateProviderPoolFile } from "./pool-file.js";
import type { ProviderPoolStore } from "./pool-store.js";

export type ProviderPoolService = {
  readonly list: Effect.Effect<ProviderPoolListResult, NodeRuntimeError>;
};

const summarizePool = (
  pool: PrivateProviderPoolFile,
  activeCredentialIds: ReadonlySet<string>,
  now: number,
) => ({
  availableCredentialCount: pool.credentials.filter(
    (credential) =>
      providerCredentialIsLeaseEligible(credential, now) &&
      !activeCredentialIds.has(credential.credentialId),
  ).length,
  credentialCount: pool.credentials.length,
  default: pool.default,
  model: pool.model,
  poolId: pool.poolId,
  providerId: pool.providerId,
});

const attachActiveLeases = (
  pools: readonly PrivateProviderPoolFile[],
  leases: ProviderCredentialLeaseAuthority | undefined,
) =>
  Effect.all(
    pools.map((pool) =>
      leases === undefined
        ? Effect.succeed([pool, new Set<string>()] as const)
        : leases
            .activeCredentialIds(pool.poolId)
            .pipe(Effect.map((active) => [pool, active] as const)),
    ),
  );

const parsePoolSummary = (
  pools: readonly (readonly [PrivateProviderPoolFile, ReadonlySet<string>])[],
  now: number,
) =>
  Effect.try({
    catch: () =>
      makeNodeRuntimeError(
        "configuration_invalid",
        "The Maia provider pool store is unavailable.",
      ),
    try: () =>
      providerPoolListResultSchema.parse({
        method: "provider.pool.list",
        pools: pools.map(([pool, active]) => summarizePool(pool, active, now)),
        releaseQualified: false,
        schemaVersion: PROVIDER_SCHEMA_VERSION,
      }),
  });

export const makeProviderPoolService = (
  store: ProviderPoolStore,
  leases?: ProviderCredentialLeaseAuthority,
): ProviderPoolService => ({
  list: store.list.pipe(
    Effect.flatMap((pools) => attachActiveLeases(pools, leases)),
    Effect.flatMap((pools) =>
      DateTime.now.pipe(
        Effect.flatMap((dateTime) =>
          parsePoolSummary(pools, Date.parse(DateTime.formatIso(dateTime))),
        ),
      ),
    ),
  ),
});
