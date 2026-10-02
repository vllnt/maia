import type { DatabaseSync } from "node:sqlite";

import type { InvocationSessionAttachmentIssue } from "@maiaos/protocol/invocation-context-candidate";
import { DateTime, Effect, type Semaphore } from "effect";

import type { NodeRuntimeError } from "../runtime/errors.js";
import {
  wrapStoreRead,
  wrapStoreWrite,
} from "../storage/journal/store-effect.js";

import type { InvocationAttachmentStore } from "./attachment-channel.js";
import {
  issueInvocationSessionAttachment,
  resolveInvocationSessionAttachment,
  revokeInvocationSessionAttachment,
} from "./attachment-storage.js";

type AttachmentStoreInput = {
  readonly database: DatabaseSync;
  readonly semaphore: Semaphore.Semaphore;
  readonly verifyOwner: (
    processOwnerId: string,
  ) => Effect.Effect<void, NodeRuntimeError>;
};

const resolveAttachment = Effect.fn("InvocationAttachmentStore.resolve")(
  function* (input: AttachmentStoreInput, credentialDigest: string) {
    const recordedAt = DateTime.formatIso(yield* DateTime.now);
    return yield* wrapStoreRead(() =>
      resolveInvocationSessionAttachment(
        input.database,
        credentialDigest,
        recordedAt,
      ),
    );
  },
);

export const makeInvocationAttachmentStore = (
  input: AttachmentStoreInput,
): InvocationAttachmentStore => ({
  issue: (issue: InvocationSessionAttachmentIssue) =>
    wrapStoreWrite(
      input.semaphore,
      input.verifyOwner(issue.processOwnerId),
      (recordedAt) =>
        issueInvocationSessionAttachment(input.database, issue, recordedAt),
    ),
  resolve: (credentialDigest) => resolveAttachment(input, credentialDigest),
  revoke: (attachmentId, expectedRevision) =>
    wrapStoreWrite(input.semaphore, Effect.void, (recordedAt) =>
      revokeInvocationSessionAttachment({
        attachmentId,
        database: input.database,
        expectedRevision,
        recordedAt,
      }),
    ),
  verifyOwner: input.verifyOwner,
});
