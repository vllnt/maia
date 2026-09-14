import { describe, expect, it } from "vitest";

import {
  agentWorkerOperationRequestSchema,
  agentWorkerOperationResponseSchema,
} from "./worker-operation.js";

const request = {
  method: "session.show",
  requestId: "request_1",
  schemaVersion: "maia.agent-worker-operation/v1",
};
describe("private worker operation request", () => {
  it("accepts only the fixed target-free read", () => {
    expect(agentWorkerOperationRequestSchema.parse(request)).toEqual(request);
  });
  it.each([
    { actorId: "actor_1" },
    { sessionId: "session_2" },
    { workspaceId: "workspace_2" },
    { definitionRef: {} },
    { parameters: {} },
    { method: "session.list" },
    { requestId: "" },
    { requestId: "x".repeat(1025) },
    { schemaVersion: "v2" },
  ])(
    "rejects authority, unsupported operations, and malformed identity: %j",
    (extra) => {
      expect(
        agentWorkerOperationRequestSchema.safeParse({ ...request, ...extra })
          .success,
      ).toBe(false);
    },
  );
  it("accepts a correlated public projection and rejects extra authority", () => {
    const response = {
      requestId: request.requestId,
      result: {
        method: "session.show",
        session: {
          createdAt: "2026-01-01T00:00:00.000Z",
          id: "session_1",
          projectId: "project_1",
          revision: "1",
          schemaVersion: 4,
          state: "idle",
          updatedAt: "2026-01-01T00:00:00.000Z",
          workspaceId: "workspace_1",
          workspaceRevision: "1",
        },
      },
      schemaVersion: request.schemaVersion,
    };
    expect(agentWorkerOperationResponseSchema.parse(response)).toEqual(
      response,
    );
    expect(
      agentWorkerOperationResponseSchema.safeParse({
        ...response,
        actorId: "actor_1",
      }).success,
    ).toBe(false);
  });
  it("rejects fabricated and oversized responses", () => {
    expect(
      agentWorkerOperationResponseSchema.safeParse({ ...request, result: {} })
        .success,
    ).toBe(false);
    expect(
      agentWorkerOperationResponseSchema.safeParse({
        requestId: "x".repeat(65_537),
        result: {},
        schemaVersion: request.schemaVersion,
      }).success,
    ).toBe(false);
  });
});
