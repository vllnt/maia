import { Effect } from "effect";

import { showAuthenticatedClientContext } from "../invocation-context/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";

import type { GoalRequest, GoalResult } from "./contract.js";
import type { GoalDatabaseOperations } from "./database-operations.js";

export type GoalRequestServices = {
  readonly database: Pick<
    GoalDatabaseOperations,
    "executeGoalRequest" | "pendingPauseInterrupts"
  >;
  /** Interrupts one turn as the person, under the command ID the pause derived for it. */
  readonly interruptTurn: (input: {
    readonly commandId: string;
    readonly turnId: string;
  }) => Effect.Effect<unknown, NodeRuntimeError>;
  readonly profile: string;
};

/**
 * A confirmed pause, new or replayed, then stops each turn it named that is
 * still open and has no interrupt yet, one at a time. The pause stands even
 * when an interrupt fails, and a retry interrupts the turns still open.
 */
const interruptPaused = (services: GoalRequestServices, result: GoalResult) =>
  result.method === "session.pause.confirm"
    ? services.database
        .pendingPauseInterrupts({
          commandId: result.commandId,
          turns: result.interrupted,
        })
        .pipe(
          Effect.flatMap((pending) =>
            Effect.forEach(pending, services.interruptTurn, { discard: true }),
          ),
          Effect.as(result),
        )
    : Effect.succeed(result);

const operatorRequired = () =>
  makeNodeRuntimeError(
    "authentication_failed",
    "A Session's goal needs an authenticated operator without an Invocation attachment.",
  );

/**
 * Precondition: the Node transport authenticated the profile's operator, a
 * person. Every goal operation, the read included, needs that operator: an
 * agent never changes its own goal, and an attached principal is never
 * upgraded.
 */
export const executeGoalRequest = Effect.fn("Goal.executeRequest")(function* (
  services: GoalRequestServices,
  request: GoalRequest,
  invocationCredential?: Uint8Array,
): Effect.fn.Return<GoalResult, NodeRuntimeError> {
  if (invocationCredential !== undefined)
    return yield* Effect.fail(operatorRequired());
  const client = yield* showAuthenticatedClientContext(services.profile);
  if (client.attachmentUsed || client.principal.kind !== "client")
    return yield* Effect.fail(operatorRequired());
  const result = yield* services.database.executeGoalRequest(
    client.actorId,
    request,
  );
  return yield* interruptPaused(services, result);
});
