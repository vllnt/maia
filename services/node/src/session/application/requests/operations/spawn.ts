import { Effect } from "effect";

import {
  previewDeadline,
  previewProofBinding,
  requireMintedPreview,
} from "../../../preview-proof/index.js";
import {
  requireDelegationAdmission,
  spawnCreateRequest,
  spawnDelegation,
  spawnDigest,
} from "../../delegation/index.js";

import {
  LOCAL_USER_ACTOR_ID,
  type SessionCreator,
  type SessionRequest,
  type SessionRequestServices,
} from "./contract.js";
import {
  createSessionRequest,
  creationDigest,
  receiptedCreation,
} from "./create.js";

/** What a spawn will do, refused here when the child's grant exceeds its parent's or this Node cannot admit it; nothing persists until the confirmation. */
export const spawnPreviewRequest = Effect.fn("Session.spawnPreview")(function* (
  services: SessionRequestServices,
  request: Extract<
    SessionRequest,
    { readonly method: "session.spawn.preview" }
  >,
) {
  yield* requireDelegationAdmission(services, request.parameters);
  const validUntil = yield* previewDeadline;
  const bound = { ...request.parameters, expectedRevision: "0" as const };
  const inputDigest = spawnDigest(LOCAL_USER_ACTOR_ID, bound);
  return {
    ...bound,
    inputDigest,
    method: "session.spawn.preview" as const,
    proof: services.database.previewProofs.seal(
      previewProofBinding(inputDigest, validUntil),
    ),
    validUntil,
  };
});

type SpawnConfirmation = Extract<
  SessionRequest,
  { readonly method: "session.spawn.confirm" }
>["parameters"];

/** The create a spawn sends and who it names as the creator: the operator, delegating under the parent. */
const spawnCreation = (parameters: SpawnConfirmation) => {
  const create = spawnCreateRequest(parameters);
  const creator: SessionCreator = {
    actorId: LOCAL_USER_ACTOR_ID,
    delegation: spawnDelegation(parameters),
  };
  return {
    command: {
      creator,
      requestDigest: creationDigest(create.parameters, creator),
    },
    create,
    creator,
  };
};

/** A new spawn is a preview this Node minted, and this Node admits it again: it checks the grant ceiling here instead of trusting the preview. */
const requireNewSpawn = Effect.fn("Session.requireNewSpawn")(function* (
  services: SessionRequestServices,
  parameters: SpawnConfirmation,
) {
  yield* requireMintedPreview(services, {
    digest: spawnDigest(LOCAL_USER_ACTOR_ID, parameters),
    operation: "spawn",
    parameters,
  });
  yield* requireDelegationAdmission(services, parameters);
});

/**
 * A spawn creates an executor Session under a create receipt, so a retry
 * replays it even after the preview expires. The child links to its parent in
 * the create transaction.
 */
export const spawnConfirmRequest = Effect.fn("Session.spawnConfirm")(function* (
  services: SessionRequestServices,
  request: Extract<
    SessionRequest,
    { readonly method: "session.spawn.confirm" }
  >,
) {
  const { parameters } = request;
  const { command, create, creator } = spawnCreation(parameters);
  const prior = yield* receiptedCreation(services, create, command);
  if (prior === undefined) yield* requireNewSpawn(services, parameters);
  const created =
    prior ?? (yield* createSessionRequest(services, create, creator));
  return {
    delivery: created.delivery,
    method: "session.spawn.confirm" as const,
    parentSessionId: parameters.parent.sessionId,
    receipt: created.receipt,
    session: created.session,
  };
});
