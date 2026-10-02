import { Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";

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
 * Tries to end every stopped runtime, one failure never skipping the others.
 * A runtime that did not end in time fails the answer retryably: the hold is
 * already committed, and the same confirmation replays its receipt and tries
 * again.
 */
const endRuntimes = Effect.fn("Hold.endRuntimes")(function* (
  services: HoldRequestServices,
  input: { readonly holdId: string; readonly sessionIds: readonly string[] },
) {
  const outcomes = yield* Effect.forEach(
    input.sessionIds,
    (sessionId) => Effect.result(services.endSessionRuntime(sessionId)),
    { concurrency: "unbounded" },
  );
  const pending = outcomes.filter(
    (outcome) => outcome._tag === "Failure" || !outcome.success,
  ).length;
  if (pending > 0)
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "saturated",
        `Hold ${input.holdId} is placed, but ${String(pending)} stopped Session runtime(s) are still ending; repeat the same confirmation to wait for them.`,
        true,
      ),
    );
});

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
    yield* endRuntimes(services, {
      holdId: result.hold.id,
      sessionIds: result.stoppedSessionIds,
    });
  return result;
});
