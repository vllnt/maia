import { Effect } from "effect";

import { showAuthenticatedClientContext } from "../../invocation-context/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import type {
  GoalMutationRequest,
  GoalRequest,
  GoalResult,
} from "../records/index.js";
import type { GoalDatabaseOperations } from "../store/index.js";

/** Hands a Session's running turn its due goal as a steer, once per command ID. */
export type GoalSteer = (input: {
  readonly commandId: string;
  readonly sessionId: string;
}) => Effect.Effect<unknown, NodeRuntimeError>;

/** A person's goal change for the harness's own `/goal`: the person, the goal revision it made and the new text, or none for a clear. */
export type GoalMirror = (input: {
  readonly actorId: string;
  readonly commandId: string;
  readonly revision: string;
  readonly sessionId: string;
  readonly text?: string;
}) => Effect.Effect<unknown, NodeRuntimeError>;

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
  /** Replaces the harness's own goal after a person's change; absent, the Node sends none. */
  readonly mirrorGoal?: GoalMirror;
  readonly profile: string;
  readonly steerGoal: GoalSteer;
};

const STEERED_METHODS: ReadonlySet<GoalRequest["method"]> = new Set([
  "goal.clear",
  "goal.mark",
  "goal.set",
  "goal.transition",
  "goal.update",
] satisfies GoalMutationRequest["method"][]);

/**
 * After a new change of a Session's goal, by a person or its parent, hands
 * the Session's running turn the goal now due as a steer. The change stands
 * whatever the steer does: the Node logs a failed steer, and the next turn
 * leads with the goal. A retried change steers nothing again.
 */
export const steerChangedGoal = (
  steer: GoalSteer,
  request: GoalRequest,
  result: GoalResult,
): Effect.Effect<GoalResult> => {
  if (
    !STEERED_METHODS.has(request.method) ||
    !("delivery" in result) ||
    result.delivery !== "new" ||
    !("commandId" in request.parameters)
  )
    return Effect.succeed(result);
  const { commandId, sessionId } = request.parameters;
  return steer({ commandId: `goal:${commandId}`, sessionId }).pipe(
    Effect.catch((error) =>
      Effect.logWarning(
        "maia.node.goal_steer_failed",
        new Map<string, unknown>([
          ["code", error.code],
          ["sessionId", sessionId],
        ]),
      ),
    ),
    Effect.as(result),
  );
};

/** The text a person's new change gives the harness's goal, with the goal revision it made: none for a clear; a change of the lines alone, or any other method, gives nothing. */
const mirrorOf = (
  request: GoalRequest,
  result: GoalResult,
):
  | undefined
  | {
      readonly commandId: string;
      readonly revision: string;
      readonly text?: string;
    } => {
  if (!("delivery" in result) || result.delivery !== "new") return undefined;
  if (result.method === "goal.clear")
    return { commandId: result.commandId, revision: result.revision };
  if (
    result.method === "goal.set" ||
    (result.method === "goal.update" &&
      request.method === "goal.update" &&
      request.parameters.text !== undefined)
  )
    return {
      commandId: result.commandId,
      revision: result.goal.revision,
      text: result.goal.text,
    };
  return undefined;
};

/**
 * After a person's new set, text update or clear of a Session's goal,
 * replaces the harness's own goal (`/goal clear`, then `/goal <text>`). Like
 * the steer, the change stands whatever the mirror does: the Node logs a
 * failure. A retried change mirrors nothing again.
 */
export const mirrorChangedGoal = (
  mirror: GoalMirror | undefined,
  actorId: string,
  change: { readonly request: GoalRequest; readonly result: GoalResult },
): Effect.Effect<GoalResult> => {
  const { request, result } = change;
  const mirrored = mirrorOf(request, result);
  if (
    mirror === undefined ||
    mirrored === undefined ||
    !("sessionId" in request.parameters)
  )
    return Effect.succeed(result);
  const { sessionId } = request.parameters;
  return mirror({ ...mirrored, actorId, sessionId }).pipe(
    Effect.catch((error) =>
      Effect.logWarning(
        "maia.node.goal_mirror_failed",
        new Map<string, unknown>([
          ["code", error.code],
          ["sessionId", sessionId],
        ]),
      ),
    ),
    Effect.as(result),
  );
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
  const settled = yield* interruptPaused(services, result);
  const steered = yield* steerChangedGoal(services.steerGoal, request, settled);
  return yield* mirrorChangedGoal(services.mirrorGoal, client.actorId, {
    request,
    result: steered,
  });
});
