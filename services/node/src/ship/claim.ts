import { PR_MERGE_METHODS } from "@maiaos/protocol";
import { Cause, Effect, Option, Ref, Schema } from "effect";

import { canonicalJson } from "../canonical-json/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";

import type { ShipInput, ShipServices } from "./contract.js";
import type { CodeHostPull } from "./publication/index.js";
import type { ShipClaim, ShipIdentity } from "./storage/index.js";

const otherInput = () =>
  makeNodeRuntimeError(
    "storage_conflict",
    "The command identifier was already used for different input.",
  );

/** The claim an earlier attempt of this command left, or none; refused when it holds other input. */
export const claimOf = (services: ShipServices, identity: ShipIdentity) =>
  services.store
    .findClaim(identity.commandId)
    .pipe(
      Effect.flatMap((claim) =>
        claim === undefined ||
        (claim.identity.actorId === identity.actorId &&
          claim.identity.method === identity.method &&
          claim.identity.requestDigest === identity.requestDigest)
          ? Effect.succeed(claim)
          : Effect.fail(otherInput()),
      ),
    );

/**
 * The command a person's claim holds, for a new preview of it; none when no
 * claim. A claim of another actor or another method is other input: a ship
 * never previews a merge's claim, nor a merge a ship's.
 */
export const claimedBy = (
  services: ShipServices,
  identity: Pick<ShipIdentity, "actorId" | "commandId" | "method">,
): Effect.Effect<ShipClaim | undefined, NodeRuntimeError> =>
  services.store
    .findClaim(identity.commandId)
    .pipe(
      Effect.flatMap((claim) =>
        claim === undefined ||
        (claim.identity.actorId === identity.actorId &&
          claim.identity.method === identity.method)
          ? Effect.succeed(claim)
          : Effect.fail(otherInput()),
      ),
    );

/** Decodes what a claim holds; a row that does not decode is other input, never a defect. */
export const decodeClaimed = <TValue>(
  schema: Schema.Codec<TValue, string>,
  json: string,
): Effect.Effect<TValue, NodeRuntimeError> =>
  Schema.decodeUnknownEffect(schema)(json).pipe(
    Effect.mapError(() => otherInput()),
  );

/** A ship command as its claim holds it: the confirmation without the preview's seal. */
export const commandSchema = Schema.fromJsonString(
  Schema.Struct({
    body: Schema.String,
    commandId: Schema.String,
    draft: Schema.Boolean,
    headRevision: Schema.String,
    message: Schema.optional(Schema.String),
    sessionId: Schema.String,
    title: Schema.String,
    tree: Schema.String,
  }),
);

export const targetSchema = Schema.fromJsonString(
  Schema.Struct({
    base: Schema.String,
    branch: Schema.String,
    pullRequest: Schema.optional(Schema.Int),
    repository: Schema.String,
  }),
);

/** How far a confirmation's writes went: none, one begun, or one that took effect. */
type Progress = "landed" | "none" | "started";

/** Whether the claim stays: a write took effect, or one began and the code host's answer is unknown. */
const keepsClaim = (
  progress: Progress,
  cause: Cause.Cause<NodeRuntimeError>,
): boolean =>
  progress === "landed" ||
  (progress === "started" &&
    (Cause.hasInterrupts(cause) ||
      Option.exists(
        Cause.findErrorOption(cause),
        (error) => error.code === "repository_unavailable",
      )));

/**
 * Runs a confirmation's writes under the claim it holds. `start` marks a
 * write begun, `landed` one that took effect. The claim stays once a write
 * landed, in this attempt or, as the caller's `landed` says, an earlier one, and
 * while a begun write's outcome is unknown: the code host's answer went
 * missing or the confirmation stopped. Any other failure drops it, so a
 * later attempt needs a sealed preview again.
 */
export const underClaim = <TValue>(
  services: ShipServices,
  claim: { readonly commandId: string; readonly landed: boolean },
  writes: (marks: {
    readonly landed: Effect.Effect<void>;
    readonly start: Effect.Effect<void>;
  }) => Effect.Effect<TValue, NodeRuntimeError>,
) =>
  Ref.make<Progress>(claim.landed ? "landed" : "none").pipe(
    Effect.flatMap((progress) =>
      writes({
        landed: Ref.set(progress, "landed"),
        start: Ref.update(progress, (now) =>
          now === "none" ? "started" : now,
        ),
      }).pipe(
        Effect.onError((cause) =>
          Ref.get(progress).pipe(
            Effect.flatMap((now) =>
              keepsClaim(now, cause)
                ? Effect.void
                : Effect.ignore(services.store.release(claim.commandId)),
            ),
          ),
        ),
      ),
    ),
  );

export const CONFIRM_METHOD = "pr.merge.confirm";

const otherMerge = () =>
  makeNodeRuntimeError(
    "storage_conflict",
    "The command identifier holds another merge: its pull request or method differ.",
  );

const claimedHeadMoved = () =>
  makeNodeRuntimeError(
    "storage_conflict",
    "The pull request's head moved since this command claimed its merge; merge it under a new command.",
  );

export const retargeted = () =>
  makeNodeRuntimeError(
    "storage_conflict",
    "The pull request's base or head branch changed since it was proposed; propose the merge again.",
  );

/** The branches a merge binds: the base it lands in and the head it takes. */
export type Branches = Pick<CodeHostPull, "base" | "head">;

export const branchesJson = ({ base, head }: Branches): string =>
  canonicalJson({ base, head });

/** A merge command as its claim holds it: the confirmation without the preview's seal. */
const claimedSchema = Schema.fromJsonString(
  Schema.Struct({
    headRevision: Schema.String,
    mergeMethod: Schema.Literals(PR_MERGE_METHODS),
    number: Schema.Int,
    repository: Schema.String,
  }),
);

/**
 * The merge a claim holds for this pull request, by the method asked for,
 * at the head and on the branches the code host reads now; none without a
 * claim. Another pull request or method is other input; moved branches
 * fail as retargeted and a moved head as a claim that can no longer merge.
 */
export const claimedMerge = Effect.fn("Merge.claimed")(function* (
  services: ShipServices,
  actorId: string,
  read: {
    readonly input: ShipInput<"pr.merge.preview">;
    readonly pull: CodeHostPull;
  },
) {
  const { input, pull } = read;
  const claim = yield* claimedBy(services, {
    actorId,
    commandId: input.commandId,
    method: CONFIRM_METHOD,
  });
  if (claim === undefined) return;
  const claimed = yield* decodeClaimed(claimedSchema, claim.inputJson);
  if (
    claimed.repository !== input.repository ||
    claimed.number !== input.number ||
    (input.mergeMethod ?? claimed.mergeMethod) !== claimed.mergeMethod
  )
    return yield* Effect.fail(otherMerge());
  if (claim.targetJson !== branchesJson(pull))
    return yield* Effect.fail(retargeted());
  if (claimed.headRevision !== pull.headRevision)
    return yield* Effect.fail(claimedHeadMoved());
  return claimed;
});
