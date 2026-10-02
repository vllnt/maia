import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import {
  applyMigrations,
  configureDatabase,
} from "../storage/schema/migrations.js";

import {
  expireInvocationSessionAttachments,
  issueInvocationSessionAttachment,
  resolveInvocationSessionAttachment,
  revokeActiveInvocationSessionAttachments,
  revokeInvocationSessionAttachment,
} from "./attachment-storage.js";

const issuedAt = "2026-08-20T00:00:00.000Z";
const expiresAt = "2026-08-20T00:15:00.000Z";
const digest = `sha256:${"a".repeat(64)}`;

const makeDatabase = (): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, 18, issuedAt);
  database.exec(`
    INSERT INTO projects(project_id, name, revision, created_at, updated_at)
    VALUES ('project_ic1', 'IC1', 1, '${issuedAt}', '${issuedAt}');
    INSERT INTO workspaces(
      workspace_id, project_id, name, kind, state, revision, created_at, updated_at
    ) VALUES (
      'workspace_ic1', 'project_ic1', 'main', 'local-main', 'ready', 1,
      '${issuedAt}', '${issuedAt}'
    );
    INSERT INTO sessions(
      session_id, workspace_id, workspace_revision, runtime, profile, state,
      revision, created_at, updated_at
    ) VALUES (
      'session_ic1', 'workspace_ic1', 1, 'codex', 'codex', 'running', 1,
      '${issuedAt}', '${issuedAt}'
    );
  `);
  return database;
};

const issue = {
  allowedActions: ["context.show"],
  credentialDigest: digest,
  expiresAt,
  processOwnerId: "process_owner_ic1",
  sessionId: "session_ic1",
  workspaceId: "workspace_ic1",
};

describe("IC1 Session Invocation attachment storage", () => {
  it("issues, resolves, and revision-fences a digest-only attachment", () => {
    const database = makeDatabase();
    const attachment = issueInvocationSessionAttachment(
      database,
      issue,
      issuedAt,
    );
    expect(attachment).toMatchObject({
      allowedActions: ["context.show"],
      revision: "1",
      state: "active",
    });
    expect(JSON.stringify(attachment)).not.toContain(digest);
    expect(
      resolveInvocationSessionAttachment(database, digest, issuedAt),
    ).toEqual(attachment);
    expect(() =>
      issueInvocationSessionAttachment(
        database,
        { ...issue, credentialDigest: `sha256:${"b".repeat(64)}` },
        issuedAt,
      ),
    ).toThrow(expect.objectContaining({ code: "storage_conflict" }));

    const revoked = revokeInvocationSessionAttachment({
      attachmentId: attachment.attachmentId,
      database,
      expectedRevision: "1",
      recordedAt: "2026-08-20T00:01:00.000Z",
    });
    expect(revoked).toMatchObject({ revision: "2", state: "revoked" });
    expect(() =>
      resolveInvocationSessionAttachment(database, digest, issuedAt),
    ).toThrow(expect.objectContaining({ code: "authentication_failed" }));
    database.close();
  });

  it("expires at the deadline and revokes all active rows on restart", () => {
    const database = makeDatabase();
    issueInvocationSessionAttachment(database, issue, issuedAt);
    expect(expireInvocationSessionAttachments(database, expiresAt)).toBe(1);
    expect(() =>
      resolveInvocationSessionAttachment(database, digest, expiresAt),
    ).toThrow(expect.objectContaining({ code: "authentication_failed" }));

    database.prepare("DELETE FROM invocation_session_attachments").run();
    issueInvocationSessionAttachment(
      database,
      { ...issue, credentialDigest: `sha256:${"c".repeat(64)}` },
      issuedAt,
    );
    expect(
      revokeActiveInvocationSessionAttachments(
        database,
        "2026-08-20T00:02:00.000Z",
      ),
    ).toBe(1);
    database.close();
  });

  it("rejects expiry beyond fifteen minutes and mismatched Session scope", () => {
    const database = makeDatabase();
    expect(() =>
      issueInvocationSessionAttachment(
        database,
        { ...issue, expiresAt: "2026-08-20T00:15:01.000Z" },
        issuedAt,
      ),
    ).toThrow(expect.objectContaining({ code: "storage_conflict" }));
    expect(() =>
      issueInvocationSessionAttachment(
        database,
        {
          ...issue,
          credentialDigest: `sha256:${"d".repeat(64)}`,
          workspaceId: "workspace_other",
        },
        issuedAt,
      ),
    ).toThrow(expect.objectContaining({ code: "storage_conflict" }));
    database.close();
  });
});
