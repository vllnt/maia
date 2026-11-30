import type {
  SessionDetachConfirmParameters,
  SessionDetachConfirmResult,
  SessionDetachPreviewParameters,
  SessionDetachPreviewResult,
} from "@maiaos/protocol";
import { Clock, Effect } from "effect";

import { commandReceiptFromPersisted } from "../../command-receipt/storage/index.js";
import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import {
  previewDeadline,
  previewProofBinding,
  type ProofServices,
} from "../../session/preview-proof/index.js";

import { detachDigest, detachedAttachment } from "./claim.js";
import type { ClaimDatabaseOperations } from "./operations.js";

/** Detach reads and releases the claim, and confirms with the Node's one set of preview proofs. */
export type DetachServices = ProofServices & {
  readonly database: Pick<
    ClaimDatabaseOperations,
    "detachSession" | "readDetachableClaim"
  >;
};

/**
 * The claim a confirmation would release, sealed for it: the Session is at
 * rest and still holds its native session. Nothing persists until then.
 */
export const previewDetach = Effect.fn("Discovery.previewDetach")(function* (
  services: DetachServices,
  actorId: string,
  parameters: SessionDetachPreviewParameters,
): Effect.fn.Return<SessionDetachPreviewResult, NodeRuntimeError> {
  const attachment = yield* services.database.readDetachableClaim(
    parameters.sessionId,
  );
  const validUntil = yield* previewDeadline;
  const inputDigest = detachDigest({ actorId, ...parameters }, attachment);
  return {
    ...parameters,
    attachment,
    inputDigest,
    method: "session.detach.preview",
    proof: services.database.previewProofs.seal(
      previewProofBinding(inputDigest, validUntil),
    ),
    validUntil,
  };
});

/**
 * Releases the claim a person previewed: Maia stops claiming the native
 * session and writes nothing to it, and the Session stays as a record that
 * never resumes it. The store rechecks the claim in the same transaction; a
 * repeat replays the receipt.
 */
export const confirmDetach = Effect.fn("Discovery.confirmDetach")(function* (
  services: DetachServices,
  actorId: string,
  parameters: SessionDetachConfirmParameters,
): Effect.fn.Return<SessionDetachConfirmResult, NodeRuntimeError> {
  const { commandId, inputDigest, proof, sessionId, validUntil } = parameters;
  const minted =
    services.database.previewProofs.matches(
      previewProofBinding(inputDigest, validUntil),
      proof,
    ) && (yield* Clock.currentTimeMillis) < Date.parse(validUntil);
  const persisted = yield* services.database.detachSession({
    actorId,
    commandId,
    inputDigest,
    minted,
    sessionId,
  });
  return {
    attachment: detachedAttachment(persisted),
    commandId,
    delivery: persisted.duplicate ? "duplicate" : "new",
    method: "session.detach.confirm",
    receipt: commandReceiptFromPersisted(commandId, persisted),
    sessionId,
  };
});
