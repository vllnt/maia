import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { makeNodeRuntimeError } from "../runtime/errors/index.js";

import {
  makeInvocationAttachmentContextResolver,
  refuseUnsupervisedInvocationAttachment,
  showAuthenticatedClientContext,
} from "./application.js";
import type { InvocationAttachmentStore } from "./attachment-channel.js";
import { resolveAuthenticatedClientContext } from "./attachment-storage/index.js";

const attachment = {
  allowedActions: ["context.show"],
  attachmentId: "attachment_context_test",
  expiresAt: "2026-08-21T13:15:00.000Z",
  issuedAt: "2026-08-21T13:00:00.000Z",
  processOwnerId: "process_owner_context_test",
  revision: "1",
  schemaVersion: "maia.invocation-context/v1",
  sessionId: "session_context_test",
  state: "active",
  workspaceId: "workspace_context_test",
} as const;

const attachmentStore = (
  overrides: Partial<InvocationAttachmentStore> = {},
): InvocationAttachmentStore => ({
  issue: () => Effect.succeed(attachment),
  resolve: () => Effect.succeed(attachment),
  revoke: () =>
    Effect.succeed({ ...attachment, revision: "2", state: "revoked" }),
  verifyOwner: () => Effect.void,
  ...overrides,
});

describe("authenticated Client invocation context", () => {
  it("projects the connection-bound Client principal without attachments", () => {
    const projection = resolveAuthenticatedClientContext({
      profile: "default",
    });
    expect(projection).toMatchObject({
      actorId: "actor_local_user",
      allowedActions: ["context.show"],
      attachmentUsed: false,
      method: "context.show",
      principal: { id: "client_local", kind: "client" },
    });
    expect("nodeId" in projection).toBe(false);
    expect("related" in projection).toBe(false);
    expect("deviceId" in projection).toBe(false);
    expect(JSON.stringify(projection)).not.toMatch(
      /socket|credential|\/Users\/|MAIA_SESSION_ID/u,
    );
  });

  it("does not infer Session, Run, or Dispatch identity from a profile or spoofed name", async () => {
    const projection = await Effect.runPromise(
      showAuthenticatedClientContext("session_spoofed"),
    );
    expect(projection.principal).toEqual({
      id: "client_local",
      kind: "client",
    });
    expect("nodeId" in projection).toBe(false);
    expect(projection.attachmentUsed).toBe(false);
    expect("related" in projection).toBe(false);
  });

  it("projects only Session and Workspace identity from an active attachment", async () => {
    const projection = await Effect.runPromise(
      makeInvocationAttachmentContextResolver(attachmentStore())(
        new Uint8Array(32).fill(7),
      ),
    );
    expect(projection).toEqual({
      actorId: "actor_local_user",
      allowedActions: ["context.show"],
      attachmentUsed: true,
      contextRevision: "1",
      expiresAt: attachment.expiresAt,
      issuedAt: attachment.issuedAt,
      method: "context.show",
      principal: { id: attachment.sessionId, kind: "session" },
      related: {
        sessionId: attachment.sessionId,
        workspaceId: attachment.workspaceId,
      },
      schemaVersion: "maia.invocation-context/v1",
    });
    expect(JSON.stringify(projection)).not.toMatch(
      /attachment_context|process_owner|credential|digest|locator|descriptor/u,
    );
  });

  it.each(["inactive owner", "missing action"])(
    "maps %s to one generic attachment authentication failure",
    async (reason) => {
      const store =
        reason === "inactive owner"
          ? attachmentStore({
              verifyOwner: () =>
                Effect.fail(
                  makeNodeRuntimeError(
                    "storage_conflict",
                    "private owner detail",
                    true,
                  ),
                ),
            })
          : attachmentStore({
              resolve: () =>
                Effect.succeed({ ...attachment, allowedActions: [] }),
            });
      const failure = await Effect.runPromise(
        makeInvocationAttachmentContextResolver(store)(
          new Uint8Array(32).fill(9),
        ).pipe(Effect.flip),
      );
      expect(failure).toMatchObject({
        code: "authentication_failed",
        message: "The Invocation attachment is invalid or unavailable.",
        retryable: false,
      });
    },
  );

  it.each(["issue", "renew", "revoke"] as const)(
    "fails closed for unsupervised Session/Run/Dispatch %s",
    async (operation) => {
      const failures = await Promise.all(
        (["session", "run", "dispatch"] as const).map((kind) =>
          Effect.runPromise(
            refuseUnsupervisedInvocationAttachment(operation, kind).pipe(
              Effect.flip,
            ),
          ).then((failure) => ({ failure, kind })),
        ),
      );
      expect(
        failures.every(
          ({ failure, kind }) =>
            failure.code === "command_not_implemented" &&
            !failure.retryable &&
            failure.message.includes(kind) &&
            failure.message.includes(operation),
        ),
      ).toBe(true);
    },
  );
});
