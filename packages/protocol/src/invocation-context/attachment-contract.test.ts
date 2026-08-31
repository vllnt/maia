import { describe, expect, it } from "vitest";

import {
  invocationSessionAttachmentIssueSchema,
  invocationSessionAttachmentSchema,
} from "./attachment-contract.js";

const issue = {
  allowedActions: ["context.show", "run.inbox.check"],
  credentialDigest: `sha256:${"a".repeat(64)}`,
  expiresAt: "2026-08-20T00:15:00.000Z",
  processOwnerId: "process_owner_session_01",
  sessionId: "session_01",
  workspaceId: "workspace_01",
};

describe("IC1 Session Invocation attachment contract", () => {
  it("accepts bounded authority without exposing credential material", () => {
    expect(invocationSessionAttachmentIssueSchema.parse(issue)).toEqual(issue);
    const projection = {
      allowedActions: issue.allowedActions,
      attachmentId: "attachment_01",
      expiresAt: issue.expiresAt,
      issuedAt: "2026-08-20T00:00:00.000Z",
      processOwnerId: issue.processOwnerId,
      revision: "1",
      schemaVersion: "maia.invocation-context/v1",
      sessionId: issue.sessionId,
      state: "active",
      workspaceId: issue.workspaceId,
    } as const;
    expect(invocationSessionAttachmentSchema.parse(projection)).toEqual(
      projection,
    );
    expect(JSON.stringify(projection)).not.toContain(issue.credentialDigest);
  });

  it("rejects duplicate actions, raw credentials, and zero revisions", () => {
    expect(
      invocationSessionAttachmentIssueSchema.safeParse({
        ...issue,
        allowedActions: ["context.show", "context.show"],
      }).success,
    ).toBe(false);
    expect(
      invocationSessionAttachmentIssueSchema.safeParse({
        ...issue,
        credentialDigest: "secret",
      }).success,
    ).toBe(false);
    expect(
      invocationSessionAttachmentSchema.safeParse({
        allowedActions: [],
        attachmentId: "attachment_01",
        expiresAt: issue.expiresAt,
        issuedAt: "2026-08-20T00:00:00.000Z",
        processOwnerId: issue.processOwnerId,
        revision: "0",
        schemaVersion: "maia.invocation-context/v1",
        sessionId: issue.sessionId,
        state: "active",
        workspaceId: issue.workspaceId,
      }).success,
    ).toBe(false);
  });
});
