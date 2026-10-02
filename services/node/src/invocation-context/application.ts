import { createHash } from "node:crypto";

import {
  INVOCATION_CONTEXT_ALLOWED_ACTION_SHOW,
  type InvocationContextShowResult,
  invocationContextShowResultSchema,
} from "@maiaos/protocol";
import type { InvocationSessionAttachment } from "@maiaos/protocol/invocation-context-candidate";
import { Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";

import type { InvocationAttachmentStore } from "./attachment-channel.js";
import { resolveAuthenticatedClientContext } from "./resolver.js";

export type UnsupervisedAttachmentKind = "dispatch" | "run" | "session";
export type UnsupervisedAttachmentOperation = "issue" | "renew" | "revoke";

export const showAuthenticatedClientContext = Effect.fn(
  "InvocationContext.show",
)(function* (
  profile: string,
): Effect.fn.Return<InvocationContextShowResult, NodeRuntimeError> {
  return yield* Effect.try({
    catch: () =>
      makeNodeRuntimeError(
        "internal_error",
        "The authenticated Client invocation context is invalid.",
      ),
    try: () =>
      invocationContextShowResultSchema.parse(
        resolveAuthenticatedClientContext({ profile }),
      ),
  });
});

const attachmentAuthenticationFailed = () =>
  makeNodeRuntimeError(
    "authentication_failed",
    "The Invocation attachment is invalid or unavailable.",
  );

const digestCredential = (credential: Uint8Array): string =>
  `sha256:${createHash("sha256").update(credential).digest("hex")}`;

const projectAttachedSessionContext = (
  attachment: InvocationSessionAttachment,
): InvocationContextShowResult =>
  invocationContextShowResultSchema.parse({
    actorId: "actor_local_user",
    allowedActions: attachment.allowedActions,
    attachmentUsed: true,
    contextRevision: attachment.revision,
    expiresAt: attachment.expiresAt,
    issuedAt: attachment.issuedAt,
    method: "context.show",
    principal: { id: attachment.sessionId, kind: "session" },
    related: {
      sessionId: attachment.sessionId,
      workspaceId: attachment.workspaceId,
    },
    schemaVersion: attachment.schemaVersion,
  });

export type InvocationAttachmentResolver = (
  credential: Uint8Array,
) => Effect.Effect<InvocationSessionAttachment, NodeRuntimeError>;

export const makeInvocationAttachmentResolver = (
  store: InvocationAttachmentStore,
): InvocationAttachmentResolver =>
  Effect.fn("InvocationContext.resolveAttached")(
    function* (credential: Uint8Array) {
      const attachment = yield* store.resolve(digestCredential(credential));
      yield* store.verifyOwner(attachment.processOwnerId);
      return attachment;
    },
    Effect.catch(() => Effect.fail(attachmentAuthenticationFailed())),
  );

export type InvocationAttachmentContextResolver = (
  credential: Uint8Array,
) => Effect.Effect<InvocationContextShowResult, NodeRuntimeError>;

export const makeInvocationAttachmentContextResolver = (
  store: InvocationAttachmentStore,
): InvocationAttachmentContextResolver => {
  const resolve = makeInvocationAttachmentResolver(store);
  return Effect.fn("InvocationContext.showAttached")(
    function* (credential: Uint8Array) {
      const attachment = yield* resolve(credential);
      if (
        !attachment.allowedActions.includes(
          INVOCATION_CONTEXT_ALLOWED_ACTION_SHOW,
        )
      ) {
        return yield* Effect.fail(attachmentAuthenticationFailed());
      }
      return yield* Effect.try({
        catch: attachmentAuthenticationFailed,
        try: () => projectAttachedSessionContext(attachment),
      });
    },
    Effect.catch(() => Effect.fail(attachmentAuthenticationFailed())),
  );
};

export const refuseUnsupervisedInvocationAttachment = Effect.fn(
  "InvocationContext.refuseAttachment",
)(function* (
  operation: UnsupervisedAttachmentOperation,
  kind: UnsupervisedAttachmentKind,
): Effect.fn.Return<never, NodeRuntimeError> {
  return yield* Effect.fail(
    makeNodeRuntimeError(
      "command_not_implemented",
      `Unsupervised ${kind} Invocation attachment ${operation} is refused.`,
    ),
  );
});
