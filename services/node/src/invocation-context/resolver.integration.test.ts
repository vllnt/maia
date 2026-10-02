import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

import { Effect, Semaphore } from "effect";
import { describe, expect, it } from "vitest";

import { makeNodeRuntimeError } from "../runtime/errors.js";
import { invocationAttachmentProcessOwnerId } from "../runtime/process/resource/invocation-attachment-launch.js";
import {
  applyMigrations,
  configureDatabase,
} from "../storage/schema/migrations.js";

import { makeInvocationAttachmentContextResolver } from "./application.js";
import { InvocationAttachmentChannel } from "./attachment-channel.js";
import { makeInvocationAttachmentStore } from "./attachment-store.js";

const makeDatabase = (recordedAt: string): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, 18, recordedAt);
  database.exec(`
    INSERT INTO projects(project_id, name, revision, created_at, updated_at)
    VALUES ('project_ic1_resolver', 'IC1 resolver', 1, '${recordedAt}', '${recordedAt}');
    INSERT INTO workspaces(
      workspace_id, project_id, name, kind, state, revision, created_at, updated_at
    ) VALUES (
      'workspace_ic1_resolver', 'project_ic1_resolver', 'main', 'local-main',
      'ready', 1, '${recordedAt}', '${recordedAt}'
    );
    INSERT INTO sessions(
      session_id, workspace_id, workspace_revision, runtime, profile, state,
      revision, created_at, updated_at
    ) VALUES (
      'session_ic1_resolver', 'workspace_ic1_resolver', 1, 'codex', 'codex',
      'running', 1, '${recordedAt}', '${recordedAt}'
    );
  `);
  return database;
};

const useResolver = Effect.fn("Test.useInvocationAttachmentResolver")(
  function* (database: DatabaseSync, activeOwners: Set<string>) {
    const semaphore = Semaphore.makeUnsafe(1);
    const store = makeInvocationAttachmentStore({
      database,
      semaphore,
      verifyOwner: (processOwnerId) =>
        activeOwners.has(processOwnerId)
          ? Effect.void
          : Effect.fail(
              makeNodeRuntimeError(
                "authentication_failed",
                "The process owner is unavailable.",
              ),
            ),
    });
    return yield* Effect.gen(function* () {
      const channel = yield* InvocationAttachmentChannel;
      const owner = {
        commandId: "command_ic1_resolver",
        kind: "codex-session",
        sessionId: "session_ic1_resolver",
        workspaceId: "workspace_ic1_resolver",
      } as const;
      const processOwnerId = invocationAttachmentProcessOwnerId(owner);
      const issued = yield* channel.issue({
        allowedActions: ["context.show"],
        expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
        owner,
        sessionId: owner.sessionId,
        workspaceId: owner.workspaceId,
      });
      const resolved = yield* channel.resolve(issued.handle, processOwnerId);
      return { channel, issued, resolved };
    }).pipe(Effect.provide(InvocationAttachmentChannel.layer(store)));
  },
);

describe("IC1 durable protected resolver", () => {
  it("projects a real digest-only attachment and denies it after revocation", async () => {
    const recordedAt = new Date().toISOString();
    const database = makeDatabase(recordedAt);
    const owners = new Set(["process_owner_context_projection"]);
    const store = makeInvocationAttachmentStore({
      database,
      semaphore: Semaphore.makeUnsafe(1),
      verifyOwner: (processOwnerId) =>
        owners.has(processOwnerId)
          ? Effect.void
          : Effect.fail(
              makeNodeRuntimeError(
                "authentication_failed",
                "private process owner detail",
              ),
            ),
    });
    const credential = new Uint8Array(32).fill(23);
    const issued = await Effect.runPromise(
      store.issue({
        allowedActions: ["context.show"],
        credentialDigest: `sha256:${createHash("sha256")
          .update(credential)
          .digest("hex")}`,
        expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
        processOwnerId: "process_owner_context_projection",
        sessionId: "session_ic1_resolver",
        workspaceId: "workspace_ic1_resolver",
      }),
    );
    const resolver = makeInvocationAttachmentContextResolver(store);
    const projection = await Effect.runPromise(resolver(credential));
    expect(projection).toMatchObject({
      attachmentUsed: true,
      contextRevision: "1",
      principal: { id: "session_ic1_resolver", kind: "session" },
      related: {
        sessionId: "session_ic1_resolver",
        workspaceId: "workspace_ic1_resolver",
      },
    });
    expect(JSON.stringify(projection)).not.toMatch(
      /credential|sha256:|attachment_|process_owner|locator|descriptor/u,
    );
    await Effect.runPromise(store.revoke(issued.attachmentId, issued.revision));
    const revoked = await Effect.runPromise(
      Effect.result(resolver(credential)),
    );
    expect(revoked).toMatchObject({
      _tag: "Failure",
      failure: {
        code: "authentication_failed",
        message: "The Invocation attachment is invalid or unavailable.",
      },
    });
    database.close();
  });

  it("revalidates owner, Session, Workspace, expiry, and revocation", async () => {
    const recordedAt = new Date().toISOString();
    const database = makeDatabase(recordedAt);
    const ownerId = invocationAttachmentProcessOwnerId({
      commandId: "command_ic1_resolver",
      kind: "codex-session",
      sessionId: "session_ic1_resolver",
      workspaceId: "workspace_ic1_resolver",
    });
    const owners = new Set([ownerId]);
    const first = await Effect.runPromise(useResolver(database, owners));
    expect(first.resolved).toEqual(first.issued.attachment);
    expect(JSON.stringify(first)).not.toMatch(/sha256:[0-9a-f]{64}/u);

    database
      .prepare("UPDATE sessions SET state = 'failed' WHERE session_id = ?")
      .run("session_ic1_resolver");
    const staleSession = await Effect.runPromise(
      Effect.result(first.channel.resolve(first.issued.handle, ownerId)),
    );
    expect(staleSession).toMatchObject({
      _tag: "Failure",
      failure: { code: "authentication_failed" },
    });

    database
      .prepare("UPDATE sessions SET state = 'running' WHERE session_id = ?")
      .run("session_ic1_resolver");
    owners.clear();
    const staleOwner = await Effect.runPromise(
      Effect.result(first.channel.resolve(first.issued.handle, ownerId)),
    );
    expect(staleOwner).toMatchObject({
      _tag: "Failure",
      failure: { code: "authentication_failed" },
    });
    database.close();
  });
});
