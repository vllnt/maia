import { describe, expect, it } from "vitest";

import { MAIA_FEATURE_OPERATIONS } from "../feature/index.js";
import {
  localNodeRequestPayloadSchema,
  localNodeSuccessResultSchema,
} from "../local-node/index.js";

import {
  sourceControlStatusParametersSchema,
  sourceControlStatusResultSchema,
} from "./contract.js";

const OBSERVED_AT = "2026-12-05T13:00:00.000Z";

const ready = {
  accounts: [
    {
      active: true,
      host: "github.com",
      login: "example-user",
      scopes: ["gist", "read:org", "repo", "workflow"],
    },
  ],
  id: "github",
  label: "GitHub",
  state: "ready",
  support: "supported",
  tool: { command: "gh", version: "2.102.0" },
} as const;

const signedOut = {
  accounts: [],
  command: "gh auth login",
  id: "github",
  label: "GitHub",
  reason: "The gh CLI on this Node has no sign-in to github.com.",
  state: "signed_out",
  support: "supported",
  tool: { command: "gh", version: "2.102.0" },
} as const;

const result = (providers: readonly unknown[]) => ({
  method: "source-control.status",
  observedAt: OBSERVED_AT,
  providers,
});

describe("source-control.status", () => {
  it("is a read every surface but voice and agents reaches through the typed call", () => {
    const entry = MAIA_FEATURE_OPERATIONS.find(
      ({ method }) => method === "source-control.status",
    );
    expect(entry?.policy.risk).toBe("read");
    expect(entry?.policy.receipt).toBe("none");
    expect(entry?.sdk).toEqual({ client: "local-node", operation: "call" });
    expect(entry?.projections.cli).toBe(true);
    expect(entry?.projections.paired).toBe(true);
    expect(entry?.projections.voice).toBe(false);
    expect(entry?.projections.agent.access).toBe("unsupported");
  });

  it("takes no parameters", () => {
    expect(sourceControlStatusParametersSchema.safeParse({}).success).toBe(
      true,
    );
    expect(
      sourceControlStatusParametersSchema.safeParse({ refresh: true }).success,
    ).toBe(false);
    expect(
      localNodeRequestPayloadSchema.safeParse({
        method: "source-control.status",
        parameters: {},
      }).success,
    ).toBe(true);
  });

  it("accepts each supported state, a provider named as not supported, and an empty list", () => {
    const lists = [
      [ready],
      [signedOut],
      [
        {
          accounts: [],
          id: "github",
          label: "GitHub",
          reason: "The gh CLI is not on this Node's PATH.",
          state: "tool_missing",
          support: "supported",
          tool: { command: "gh" },
        },
      ],
      [{ id: "github", label: "GitHub", support: "not_supported" }],
      [],
    ];
    expect(
      lists.map(
        (providers) =>
          sourceControlStatusResultSchema.safeParse(result(providers))
            .success &&
          localNodeSuccessResultSchema.safeParse(result(providers)).success,
      ),
    ).toEqual(lists.map(() => true));
  });

  it("refuses a token, an unknown provider or state, and a field it does not define", () => {
    const refused = [
      { ...ready, token: "redacted" },
      { ...ready, accounts: [{ ...ready.accounts[0], token: "redacted" }] },
      { ...ready, id: "example-host" },
      { ...ready, state: "connected" },
      { ...ready, tool: { command: "gh", version: "2.1\n" } },
      {
        ...ready,
        accounts: [{ ...ready.accounts[0], scopes: ["Repo Admin"] }],
      },
      { ...ready, accounts: [{ ...ready.accounts[0], login: "a b" }] },
      { ...signedOut, reason: "" },
      {
        id: "github",
        label: "GitHub",
        state: "ready",
        support: "not_supported",
      },
    ];
    expect(
      refused.map(
        (provider) =>
          sourceControlStatusResultSchema.safeParse(result([provider])).success,
      ),
    ).toEqual(refused.map(() => false));
  });

  it("bounds the provider list", () => {
    expect(
      sourceControlStatusResultSchema.safeParse(
        result(Array.from({ length: 17 }, () => ready)),
      ).success,
    ).toBe(false);
  });
});
