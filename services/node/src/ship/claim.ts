import { Cause, Effect, Option, Ref, Schema } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";

import type { ShipServices } from "./contract.js";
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
