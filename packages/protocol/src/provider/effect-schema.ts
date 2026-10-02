import * as Schema from "effect/Schema";

import {
  MAX_PROVIDER_CREDENTIALS_PER_POOL,
  MAX_PROVIDER_POOL_LIST_RESULT_BYTES,
  MAX_PROVIDER_POOLS,
} from "./policy.js";
import { PROVIDER_SCHEMA_VERSION } from "./version.js";

const providerIdentifierEffectSchema = Schema.String.check(
  Schema.isBetweenLength(1, 128),
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/u),
);

const modelIdentifierEffectSchema = Schema.String.check(
  Schema.isBetweenLength(1, 256),
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/u),
);

const credentialCountEffectSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
  Schema.isLessThanOrEqualTo(MAX_PROVIDER_CREDENTIALS_PER_POOL),
);

export const providerPoolSummaryEffectSchema = Schema.Struct({
  availableCredentialCount: credentialCountEffectSchema,
  credentialCount: credentialCountEffectSchema,
  default: Schema.Boolean,
  model: modelIdentifierEffectSchema,
  poolId: providerIdentifierEffectSchema,
  providerId: providerIdentifierEffectSchema,
});

const providerPoolListResultStructEffectSchema = Schema.Struct({
  method: Schema.Literal("provider.pool.list"),
  pools: Schema.Array(providerPoolSummaryEffectSchema).check(
    Schema.isMaxLength(MAX_PROVIDER_POOLS),
  ),
  releaseQualified: Schema.Literal(false),
  schemaVersion: Schema.Literal(PROVIDER_SCHEMA_VERSION),
});

const encodedJsonBytes = (value: unknown): number =>
  new TextEncoder().encode(JSON.stringify(value)).byteLength;

export const providerPoolListResultEffectSchema =
  providerPoolListResultStructEffectSchema.check(
    Schema.makeFilter(
      (value) => {
        const poolIds = value.pools.map((pool) => pool.poolId);
        return (
          new Set(poolIds).size === poolIds.length &&
          value.pools.filter((pool) => pool.default).length <= 1 &&
          value.pools.every(
            (pool) => pool.availableCredentialCount <= pool.credentialCount,
          ) &&
          encodedJsonBytes(value) <= MAX_PROVIDER_POOL_LIST_RESULT_BYTES
        );
      },
      {
        expected:
          "a bounded provider pool list with unique pool IDs, valid counts, and at most one default",
      },
    ),
  );

export const providerPoolListParametersEffectSchema = Schema.Record(
  Schema.String,
  Schema.Never,
);

export const providerRequestPayloadEffectSchema = Schema.Struct({
  method: Schema.Literal("provider.pool.list"),
  parameters: providerPoolListParametersEffectSchema,
});
