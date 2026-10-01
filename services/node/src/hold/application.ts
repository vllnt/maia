import { Effect } from "effect";

import type { NodeRuntimeError } from "../runtime/errors.js";

import type { HoldRequest, HoldResult } from "./contract.js";
import type { HoldDatabaseOperations } from "./database-operations.js";

const LOCAL_USER_ACTOR_ID = "actor_local_user";

export type HoldRequestServices = {
  readonly database: HoldDatabaseOperations;
  /** Ends the live runtime of a Session whose durable stop already committed. */
  readonly endSessionRuntime: (
    sessionId: string,
  ) => Effect.Effect<boolean, NodeRuntimeError>;
};

/**
 * Commits a hold request, then ends the runtimes a `stop` hold stopped. The
 * durable stop commits first, so a crash before the runtimes end still leaves
 * each Session stopped; an exact retry replays the receipt and ends them again.
 */
export const executeHoldRequest = Effect.fn("Hold.executeRequest")(function* (
  services: HoldRequestServices,
  request: HoldRequest,
): Effect.fn.Return<HoldResult, NodeRuntimeError> {
  const result = yield* services.database.executeHoldRequest(
    LOCAL_USER_ACTOR_ID,
    request,
  );
  if (result.method === "hold.place.confirm")
    yield* Effect.forEach(
      result.stoppedSessionIds,
      services.endSessionRuntime,
      {
        concurrency: "unbounded",
        discard: true,
      },
    );
  return result;
});
