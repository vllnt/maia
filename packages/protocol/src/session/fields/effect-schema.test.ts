import { describe, expect, it } from "vitest";

import { MAIA_FEATURE_OPERATIONS } from "../../feature/index.js";
import { localNodeRequestPayloadSchema } from "../../local-node/index.js";

const defaultGroups: null = JSON.parse("null");
const sealed = {
  inputDigest: "a".repeat(64),
  proof: "B".repeat(43),
  validUntil: "2026-11-25T08:00:00.000Z",
};

describe("session.tools.set", () => {
  const target = {
    change: { mcpServers: [], tools: defaultGroups },
    commandId: "command_tools",
    sessionId: "session_1",
  };

  it("decodes the change on the request boundary and distinguishes omitted, default, and empty groups", () => {
    const method = "session.tools.set.preview";
    expect(
      localNodeRequestPayloadSchema.parse({ method, parameters: target }),
    ).toEqual({ method, parameters: target });
    [
      { mcpServers: [] },
      { tools: [] },
      { tools: ["inbox", "secrets"] },
    ].forEach((change) => {
      expect(
        localNodeRequestPayloadSchema.parse({
          method,
          parameters: { ...target, change },
        }),
      ).toEqual({ method, parameters: { ...target, change } });
    });
    [
      {},
      { tools: ["board", "board"] },
      { tools: ["unknown"] },
      { mcpServers: ["maia-reserved"] },
    ].forEach((change) => {
      expect(
        localNodeRequestPayloadSchema.safeParse({
          method,
          parameters: { ...target, change },
        }).success,
      ).toBe(false);
    });
  });

  it("requires the revision and sealed proof to confirm, with a trusted-client receipt policy", () => {
    const method = "session.tools.set.confirm";
    const parameters = { ...target, ...sealed, expectedRevision: "1" };
    expect(localNodeRequestPayloadSchema.parse({ method, parameters })).toEqual(
      { method, parameters },
    );
    expect(
      localNodeRequestPayloadSchema.safeParse({ method, parameters: target })
        .success,
    ).toBe(false);
    expect(
      MAIA_FEATURE_OPERATIONS.find((entry) => entry.method === method),
    ).toMatchObject({
      policy: {
        confirmation: "trusted-client-required",
        receipt: "required",
        revisionGuard: true,
      },
      projections: { cli: true, loopbackOnly: true, paired: false },
    });
  });
});
