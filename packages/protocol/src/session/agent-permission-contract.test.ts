import { describe, expect, it } from "vitest";

import {
  localNodeRequestPayloadSchema,
  localNodeSuccessResultSchema,
} from "../local-node/contract.js";
import { LOCAL_NODE_METHOD_EXPOSURE } from "../local-node/methods.js";

import {
  agentPermissionConfirmParametersSchema,
  agentPermissionConfirmResultSchema,
  agentPermissionPreviewParametersSchema,
  agentPermissionPreviewResultSchema,
} from "./contract.js";

const input = {
  commandId: "grant_01",
  definitionRef: {
    contentDigest: `sha256:${"a".repeat(64)}`,
    key: "assistant",
    version: "v1",
  },
  expectedSessionRevision: "2",
  expectedWorkspaceRevision: "1",
  operationIds: ["session.list", "session.show"],
  sessionId: "session_01",
  workspaceId: "workspace_01",
} as const;
const issuedAt = "2026-08-21T00:00:00.000Z";
const confirmation = {
  ...input,
  inputDigest: `sha256:${"b".repeat(64)}`,
  proof: "p".repeat(43),
};
const preview = {
  ...confirmation,
  actorId: "actor_local_user",
  expiresAt: "2026-08-21T00:02:00.000Z",
  issuedAt,
  method: "session.agent-permission.preview",
} as const;
const grant = {
  ...input,
  actorId: preview.actorId,
  grantedAt: issuedAt,
  inputDigest: confirmation.inputDigest,
  revision: "1",
} as const;
const result = {
  delivery: "new",
  grant,
  method: "session.agent-permission.confirm",
  receipt: {
    actorId: grant.actorId,
    aggregateRevision: "1",
    commandId: input.commandId,
    createdAt: issuedAt,
    eventCursor: "1",
    method: "session.agent-permission.confirm",
    receiptId: "receipt_01",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: input.sessionId, type: "session-agent-permission" },
    updatedAt: issuedAt,
  },
} as const;

describe("Agent grant contracts", () => {
  it("registers strict preview and confirmation requests and results as human-only", () => {
    (
      [
        [preview.method, input, preview],
        [result.method, confirmation, result],
      ] as const
    ).forEach(([method, parameters, output]) => {
      expect(LOCAL_NODE_METHOD_EXPOSURE[method]).toBe("human-only");
      expect(
        localNodeRequestPayloadSchema.parse({ method, parameters }),
      ).toEqual({ method, parameters });
      expect(localNodeSuccessResultSchema.parse(output)).toEqual(output);
    });
    expect(
      agentPermissionConfirmResultSchema.parse({
        ...result,
        delivery: "duplicate",
      }).delivery,
    ).toBe("duplicate");
  });
  it("accepts unordered request sets but rejects unsupported authority and malformed bindings", () => {
    expect(
      agentPermissionPreviewParametersSchema.parse({
        ...input,
        operationIds: ["session.show", "session.list", "session.show"],
      }).operationIds,
    ).toHaveLength(3);
    [
      { actorId: "caller" },
      { expiresAt: issuedAt },
      { proof: confirmation.proof },
      { operationIds: [] },
      { operationIds: Array.from({ length: 33 }, () => "session.show") },
      { operationIds: ["session.agent-permission.confirm"] },
      { operationIds: ["execution.command.run"] },
      { operationIds: ["unknown"] },
      { sessionId: "all/targets" },
      { expectedSessionRevision: 2 },
      { definitionRef: { ...input.definitionRef, prompt: "authority" } },
      { definitionRef: { ...input.definitionRef, contentDigest: "latest" } },
    ].forEach((patch) => {
      expect(
        agentPermissionPreviewParametersSchema.safeParse({ ...input, ...patch })
          .success,
      ).toBe(false);
    });
    [
      { proof: "p".repeat(42) },
      { proof: "!".repeat(43) },
      { inputDigest: "b".repeat(64) },
      { actorId: "caller" },
    ].forEach((patch) => {
      expect(
        agentPermissionConfirmParametersSchema.safeParse({
          ...confirmation,
          ...patch,
        }).success,
      ).toBe(false);
    });
  });
  it("requires canonical preview sets, forward expiry, and strict nested objects", () => {
    [
      { operationIds: ["session.show", "session.list"] },
      { operationIds: ["session.show", "session.show"] },
      { expiresAt: issuedAt },
      { expiresAt: "2026-08-20T00:00:00.000Z" },
      { workerLease: "lease_01" },
    ].forEach((patch) => {
      expect(
        agentPermissionPreviewResultSchema.safeParse({ ...preview, ...patch })
          .success,
      ).toBe(false);
    });
  });
  it("binds successful receipts to the exact grant and never returns proof", () => {
    [
      { actorId: "other" },
      { commandId: "other" },
      { method: "session.create" },
      { aggregateRevision: "2" },
      { state: "failed" },
      { target: { id: "other", type: "session-agent-permission" } },
      { target: { id: input.sessionId, type: "session" } },
    ].forEach((patch) => {
      expect(
        agentPermissionConfirmResultSchema.safeParse({
          ...result,
          receipt: { ...result.receipt, ...patch },
        }).success,
      ).toBe(false);
    });
    [
      { proof: confirmation.proof },
      { operationIds: ["session.show", "session.list"] },
      { revision: "2" },
    ].forEach((patch) => {
      expect(
        agentPermissionConfirmResultSchema.safeParse({
          ...result,
          grant: { ...grant, ...patch },
        }).success,
      ).toBe(false);
    });
    expect(
      agentPermissionConfirmResultSchema.safeParse({
        ...result,
        proof: confirmation.proof,
      }).success,
    ).toBe(false);
    expect(
      JSON.stringify(agentPermissionConfirmResultSchema.parse(result)),
    ).not.toContain(confirmation.proof);
  });
});
