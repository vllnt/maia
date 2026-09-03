import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { executeProviderRequest } from "./application.js";
import { makeProviderPoolService } from "./service.js";

describe("provider pool list application", () => {
  it("returns only credential-free bounded summaries", async () => {
    const service = makeProviderPoolService({
      list: Effect.succeed([
        {
          credentials: [
            {
              auth: {
                access: "private-access",
                accountId: "private-account",
                expires: 1_900_000_000_000,
                refresh: "private-refresh",
                type: "oauth",
              },
              available: true,
              credentialId: "credential_primary",
            },
            {
              auth: {
                access: "private-short-lived-access",
                accountId: "private-short-lived-account",
                expires: Date.now() + 60_000,
                refresh: "private-short-lived-refresh",
                type: "oauth",
              },
              available: true,
              credentialId: "credential_short_lived",
            },
            {
              auth: {
                access: "private-exhausted-access",
                accountId: "private-exhausted-account",
                expires: 1_900_000_000_000,
                refresh: "private-exhausted-refresh",
                type: "oauth",
              },
              available: false,
              credentialId: "credential_exhausted",
            },
          ],
          default: true,
          model: "openai-codex/gpt-5.5",
          poolId: "pool_openai_codex",
          providerId: "openai-codex",
          schemaVersion: 1,
        },
      ]),
    });
    const result = await Effect.runPromise(
      executeProviderRequest(service, {
        method: "provider.pool.list",
        parameters: {},
      }),
    );
    expect(result).toEqual({
      method: "provider.pool.list",
      pools: [
        {
          availableCredentialCount: 1,
          credentialCount: 3,
          default: true,
          model: "openai-codex/gpt-5.5",
          poolId: "pool_openai_codex",
          providerId: "openai-codex",
        },
      ],
      releaseQualified: false,
      schemaVersion: "maia.provider/v1",
    });
    expect(JSON.stringify(result)).not.toContain("private-");
  });
});
