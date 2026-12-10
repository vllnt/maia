import { describe, expect, expectTypeOf, it } from "vitest";

import { MAIA_FEATURE_OPERATIONS } from "../../feature/index.js";
import {
  localNodeRequestPayloadSchema,
  localNodeSuccessResultSchema,
} from "../../local-node/index.js";
import type { InferRuntimeSchema } from "../../runtime-schema/index.js";
import type { sessionShowResultEffectSchema } from "../effect-schema.js";
import {
  type SessionContextBreakdown,
  sessionContextBreakdownSchema,
  sessionShowParametersSchema,
  type SessionShowResult,
  sessionShowResultSchema,
} from "../index.js";

import type { sessionContextBreakdownEffectSchema } from "./effect-schema.js";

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

const sampleSession = {
  createdAt: "2026-08-10T08:00:00.000Z",
  id: "session_01",
  projectId: "project_01",
  revision: "1",
  schemaVersion: 4,
  state: "idle",
  updatedAt: "2026-08-10T08:00:00.000Z",
  workspaceId: "workspace_01",
  workspaceRevision: "2",
} as const;

describe("session.show contextBreakdown contract", () => {
  it("validates reported, estimated, overflow, and negative fixtures", () => {
    expectTypeOf<SessionContextBreakdown>().toEqualTypeOf<
      typeof sessionContextBreakdownEffectSchema.Type
    >();
    expectTypeOf<SessionContextBreakdown>().toEqualTypeOf<
      InferRuntimeSchema<typeof sessionContextBreakdownSchema>
    >();
    expectTypeOf<SessionShowResult>().toEqualTypeOf<
      InferRuntimeSchema<typeof sessionShowResultSchema>
    >();
    expectTypeOf<SessionShowResult["contextBreakdown"]>().toEqualTypeOf<
      typeof sessionShowResultEffectSchema.Type.contextBreakdown
    >();
    expect(
      sessionShowParametersSchema.parse({
        includeContextBreakdown: true,
        sessionId: "session_01",
      }),
    ).toEqual({ includeContextBreakdown: true, sessionId: "session_01" });
    expect(
      sessionShowParametersSchema.safeParse({
        includeContextBreakdown: false,
        sessionId: "session_01",
      }).success,
    ).toBe(false);
    const reported: SessionContextBreakdown = {
      basis: "reported",
      compacted: true,
      overestimated: true,
      segments: [
        { basis: "estimated", kind: "system", percent: 10, tokens: 100 },
        { basis: "measured", kind: "other", percent: 105.5, tokens: 1055 },
      ],
      totalTokens: 1155,
      windowTokens: 1000,
    };
    const shown = {
      contextBreakdown: reported,
      method: "session.show",
      session: sampleSession,
    } as const;
    expect(sessionContextBreakdownSchema.parse(reported)).toEqual(reported);
    expect(sessionShowResultSchema.parse(shown)).toEqual(shown);
    expect(localNodeSuccessResultSchema.safeParse(shown).success).toBe(true);
    expect(
      [
        { ...reported, segments: [] },
        {
          ...reported,
          segments: [
            { basis: "estimated", kind: "system", percent: 10, tokens: 10 },
            { basis: "estimated", kind: "system", percent: 20, tokens: 20 },
          ],
        },
        { ...reported, windowTokens: 0 },
        { ...reported, totalTokens: -1 },
        { ...reported, extra: "leak" },
        {
          ...reported,
          segments: [
            { basis: "estimated", kind: "system", percent: -1, tokens: 10 },
          ],
        },
        {
          ...reported,
          segments: [
            { basis: "estimated", kind: "unknown", percent: 10, tokens: 10 },
          ],
        },
      ].map((bad) => sessionContextBreakdownSchema.safeParse(bad).success),
    ).toEqual([false, false, false, false, false, false, false]);
  });
});
