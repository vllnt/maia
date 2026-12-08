import { Cause, Effect, Option, Ref } from "effect";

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

/** The command a person's claim holds, for a new preview of it; none when no claim or another actor's. */
export const claimedBy = (
  services: ShipServices,
  actorId: string,
  commandId: string,
): Effect.Effect<ShipClaim | undefined, NodeRuntimeError> =>
  services.store
    .findClaim(commandId)
    .pipe(
      Effect.map((claim) =>
        claim?.identity.actorId === actorId ? claim : undefined,
      ),
    );

/** Whether a stopped attempt may have taken effect: a write started and the code host's answer is unknown. */
const outcomeUnknown = (
  started: boolean,
  cause: Cause.Cause<NodeRuntimeError>,
): boolean =>
  started &&
  (Cause.hasInterrupts(cause) ||
    Option.exists(
      Cause.findErrorOption(cause),
      (error) => error.code === "repository_unavailable",
    ));

/**
 * Runs a confirmation's writes under the claim it holds. The claim stays
 * while the outcome is unknown: a write started, then the code host's
 * answer went missing or the confirmation stopped. Any other failure, and a
 * stop before the first write, drops it, so a later attempt needs a sealed
 * preview again. `start` marks the first write.
 */
export const underClaim = <TValue>(
  services: ShipServices,
  commandId: string,
  writes: (
    start: Effect.Effect<void>,
  ) => Effect.Effect<TValue, NodeRuntimeError>,
) =>
  Ref.make(false).pipe(
    Effect.flatMap((started) =>
      writes(Ref.set(started, true)).pipe(
        Effect.onError((cause) =>
          Ref.get(started).pipe(
            Effect.flatMap((begun) =>
              outcomeUnknown(begun, cause)
                ? Effect.void
                : Effect.ignore(services.store.release(commandId)),
            ),
          ),
        ),
      ),
    ),
  );
