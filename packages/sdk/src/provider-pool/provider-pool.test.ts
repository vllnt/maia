import assert from "node:assert/strict";
import test from "node:test";

import {
  createLocalNodeClient,
  MAIA_PROTOCOL_VERSION,
  MaiaClientError,
} from "../index.js";

const isClientError =
  (code: string) =>
  (error: unknown): boolean =>
    error instanceof MaiaClientError && error.code === code;

void test("lists bounded credential-free provider pool summaries", async () => {
  let observedMethod: string | undefined;
  let observedParameters: unknown;
  const pools = [
    {
      availableCredentialCount: 2,
      credentialCount: 3,
      default: true,
      model: "openai-codex/gpt-5.5",
      poolId: "pool_openai_codex",
      providerId: "openai-codex",
    },
  ] as const;
  const client = createLocalNodeClient({
    request(envelope) {
      const payload = envelope.payload as {
        readonly method: string;
        readonly parameters: unknown;
      };
      observedMethod = payload.method;
      observedParameters = payload.parameters;
      return Promise.resolve({
        correlationId: envelope.messageId,
        kind: "response",
        messageId: "response_provider_pool_list",
        payload: {
          ok: true,
          result: {
            method: "provider.pool.list",
            pools,
            releaseQualified: false,
            schemaVersion: "maia.provider/v1",
          },
        },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
    },
  });

  const result = await client.listProviderPools(
    {},
    { messageId: "request_provider_pool_list" },
  );

  assert.equal(observedMethod, "provider.pool.list");
  assert.deepEqual(observedParameters, {});
  assert.deepEqual(result.pools, pools);
  assert.equal(result.releaseQualified, false);
});

void test("rejects provider pool responses that leak credential metadata", async () => {
  const client = createLocalNodeClient({
    request(envelope) {
      return Promise.resolve({
        correlationId: envelope.messageId,
        kind: "response",
        messageId: "response_provider_pool_list_invalid",
        payload: {
          ok: true,
          result: {
            method: "provider.pool.list",
            pools: [
              {
                accountId: "account_private",
                availableCredentialCount: 1,
                credentialCount: 1,
                default: true,
                model: "openai-codex/gpt-5.5",
                poolId: "pool_openai_codex",
                providerId: "openai-codex",
              },
            ],
            releaseQualified: false,
            schemaVersion: "maia.provider/v1",
          },
        },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
    },
  });

  await assert.rejects(
    client.listProviderPools(
      {},
      { messageId: "request_provider_pool_list_invalid" },
    ),
    isClientError("invalid_response"),
  );
});
