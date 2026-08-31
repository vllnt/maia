import { describe, expect, it } from "vitest";

import {
  INVOCATION_CONTEXT_ALLOWED_ACTION_SHOW,
  INVOCATION_CONTEXT_CLIENT_PRINCIPAL_ID,
  INVOCATION_CONTEXT_SCHEMA_VERSION,
  invocationContextShowParametersSchema,
  invocationContextShowResultSchema,
  MAX_INVOCATION_CONTEXT_ALLOWED_ACTIONS,
  MAX_INVOCATION_CONTEXT_PROJECTION_BYTES,
} from "./contract.js";

const clientProjection = {
  actorId: "actor_local_user",
  allowedActions: [INVOCATION_CONTEXT_ALLOWED_ACTION_SHOW],
  attachmentUsed: false,
  contextRevision: "1",
  method: "context.show",
  principal: {
    id: INVOCATION_CONTEXT_CLIENT_PRINCIPAL_ID,
    kind: "client",
  },
  schemaVersion: INVOCATION_CONTEXT_SCHEMA_VERSION,
} as const;

describe("invocation-context Client projection", () => {
  it("accepts the Client-only fixture and rejects excess parameters", () => {
    expect(invocationContextShowParametersSchema.parse({})).toEqual({});
    expect(invocationContextShowResultSchema.parse(clientProjection)).toEqual(
      clientProjection,
    );
    expect(
      invocationContextShowResultSchema.safeParse({
        ...clientProjection,
        nodeId: "node_01",
      }).success,
    ).toBe(false);
    expect(() =>
      invocationContextShowParametersSchema.parse({ sessionId: "session_01" }),
    ).toThrow();
    expect(() =>
      invocationContextShowParametersSchema.parse({ runId: "run_01" }),
    ).toThrow();
    expect(() =>
      invocationContextShowParametersSchema.parse({
        dispatchId: "dispatch_01",
      }),
    ).toThrow();
    expect(() =>
      invocationContextShowParametersSchema.parse({ unexpected: true }),
    ).toThrow();
    expect(() => invocationContextShowParametersSchema.parse([])).toThrow();
    expect(() =>
      invocationContextShowResultSchema.parse({
        ...clientProjection,
        secret: "must-not-pass",
      }),
    ).toThrow();
  });

  it("keeps related IDs absent on the Client fixture", () => {
    const parsed = invocationContextShowResultSchema.parse(clientProjection);
    expect("related" in parsed).toBe(false);
    expect("deviceId" in parsed).toBe(false);
    expect("issuedAt" in parsed).toBe(false);
    expect("expiresAt" in parsed).toBe(false);
    expect("nodeId" in parsed).toBe(false);
    expect(parsed.attachmentUsed).toBe(false);
    expect(parsed.principal.kind).toBe("client");
  });

  it("rejects more than 32 allowed actions and oversized projections", () => {
    const tooManyActions = {
      ...clientProjection,
      allowedActions: Array.from(
        { length: MAX_INVOCATION_CONTEXT_ALLOWED_ACTIONS + 1 },
        (_, index) => `action.${String(index)}`,
      ),
    };
    expect(() =>
      invocationContextShowResultSchema.parse(tooManyActions),
    ).toThrow();
    expect(() =>
      invocationContextShowResultSchema.parse({
        ...clientProjection,
        allowedActions: ["context.show", "context.show"],
      }),
    ).toThrow();
    const oversized = {
      ...clientProjection,
      nodeId: `node_${"a".repeat(MAX_INVOCATION_CONTEXT_PROJECTION_BYTES)}`,
    };
    expect(() => invocationContextShowResultSchema.parse(oversized)).toThrow();
  });

  it("rejects inferred Session principals and Run/Dispatch kinds", () => {
    expect(
      invocationContextShowResultSchema.safeParse({
        ...clientProjection,
        principal: { id: "session_01", kind: "session" },
      }).success,
    ).toBe(false);
    expect(
      (["run", "dispatch"] as const).every(
        (kind) =>
          !invocationContextShowResultSchema.safeParse({
            ...clientProjection,
            principal: { id: `${kind}_01`, kind },
          }).success,
      ),
    ).toBe(true);
  });
});

const sessionProjection = {
  actorId: "actor_local_user",
  allowedActions: [INVOCATION_CONTEXT_ALLOWED_ACTION_SHOW],
  attachmentUsed: true,
  contextRevision: "1",
  expiresAt: "2026-08-20T00:15:00.000Z",
  issuedAt: "2026-08-20T00:00:00.000Z",
  method: "context.show",
  principal: { id: "session_01", kind: "session" },
  related: { sessionId: "session_01", workspaceId: "workspace_01" },
  schemaVersion: INVOCATION_CONTEXT_SCHEMA_VERSION,
} as const;

describe("invocation-context Session projection", () => {
  it("accepts an attached Session principal without credential material", () => {
    expect(invocationContextShowResultSchema.parse(sessionProjection)).toEqual(
      sessionProjection,
    );
    expect(JSON.stringify(sessionProjection)).not.toMatch(
      /sha256:|credential|attachment-handle|\/Users\/|\.sock/u,
    );
  });

  it("rejects mixed Client/Session authority and Run/Dispatch related IDs", () => {
    expect(
      invocationContextShowResultSchema.safeParse({
        ...sessionProjection,
        attachmentUsed: false,
      }).success,
    ).toBe(false);
    expect(
      invocationContextShowResultSchema.safeParse({
        ...clientProjection,
        attachmentUsed: true,
      }).success,
    ).toBe(false);
    expect(
      invocationContextShowResultSchema.safeParse({
        ...sessionProjection,
        related: {
          ...sessionProjection.related,
          runId: "run_01",
        },
      }).success,
    ).toBe(false);
    expect(
      invocationContextShowResultSchema.safeParse({
        ...sessionProjection,
        credential: "secret",
      }).success,
    ).toBe(false);
  });
});
