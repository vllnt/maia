import { describe, expect, it } from "vitest";

import {
  localNodeRequestChannel,
  localNodeRequestPayloadSchema,
  localNodeSuccessResultSchema,
} from "../local-node/contract.js";

import {
  MAX_PROVIDER_POOLS,
  PROVIDER_SCHEMA_VERSION,
  providerPoolListParametersSchema,
  providerPoolListResultSchema,
} from "./contract.js";

const pool = {
  availableCredentialCount: 2,
  credentialCount: 3,
  default: true,
  model: "openai-codex/gpt-5.5",
  poolId: "pool_openai_codex",
  providerId: "openai-codex",
} as const;

const result = {
  method: "provider.pool.list",
  pools: [pool],
  releaseQualified: false,
  schemaVersion: PROVIDER_SCHEMA_VERSION,
} as const;

describe("provider pool list contract", () => {
  it("accepts the strict empty ordinary read and bounded public summary", () => {
    expect(providerPoolListParametersSchema.parse({})).toEqual({});
    const request = { method: "provider.pool.list", parameters: {} } as const;
    expect(localNodeRequestPayloadSchema.parse(request)).toEqual(request);
    expect(localNodeRequestChannel(request)).toBe("ordinary");
    expect(providerPoolListResultSchema.parse(result)).toEqual(result);
    expect(localNodeSuccessResultSchema.parse(result)).toEqual(result);
    expect(PROVIDER_SCHEMA_VERSION).toBe("maia.provider/v1");
  });

  it("rejects parameters, private fields, drift, and invalid identifiers", () => {
    expect(
      providerPoolListParametersSchema.safeParse({ providerId: "openai" })
        .success,
    ).toBe(false);
    expect(
      [
        "accountId",
        "credential",
        "health",
        "leaseId",
        "path",
        "quota",
        "updatedAt",
      ].map(
        (privateField) =>
          providerPoolListResultSchema.safeParse({
            ...result,
            pools: [{ ...pool, [privateField]: "private" }],
          }).success,
      ),
    ).toEqual(Array.from({ length: 7 }, () => false));
    expect(
      providerPoolListResultSchema.safeParse({
        ...result,
        method: "provider.pool.show",
      }).success,
    ).toBe(false);
    expect(
      providerPoolListResultSchema.safeParse({
        ...result,
        releaseQualified: true,
      }).success,
    ).toBe(false);
    expect(
      providerPoolListResultSchema.safeParse({
        ...result,
        schemaVersion: "maia.provider/v2",
      }).success,
    ).toBe(false);
    expect(
      providerPoolListResultSchema.safeParse({
        ...result,
        pools: [{ ...pool, poolId: "unsafe/pool" }],
      }).success,
    ).toBe(false);
  });

  it("enforces capacity, unique pool IDs, one default, and consistent counts", () => {
    expect(
      providerPoolListResultSchema.safeParse({
        ...result,
        pools: Array.from({ length: MAX_PROVIDER_POOLS + 1 }, (_, index) => ({
          ...pool,
          default: false,
          poolId: `pool_${String(index)}`,
        })),
      }).success,
    ).toBe(false);
    expect(
      providerPoolListResultSchema.safeParse({
        ...result,
        pools: [pool, { ...pool, default: false }],
      }).success,
    ).toBe(false);
    expect(
      providerPoolListResultSchema.safeParse({
        ...result,
        pools: [pool, { ...pool, poolId: "pool_second" }],
      }).success,
    ).toBe(false);
    expect(
      providerPoolListResultSchema.safeParse({
        ...result,
        pools: [{ ...pool, availableCredentialCount: 4 }],
      }).success,
    ).toBe(false);
    expect(
      providerPoolListResultSchema.safeParse({
        ...result,
        pools: [{ ...pool, credentialCount: -1 }],
      }).success,
    ).toBe(false);
  });
});
