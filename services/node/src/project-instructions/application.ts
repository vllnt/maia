import type { InvocationContextShowResult } from "@maiaos/protocol";
import { Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";

import type {
  ProjectInstructionsRequest,
  ProjectInstructionsResult,
} from "./contract.js";
import type { ProjectInstructionsDatabaseOperations } from "./database-operations.js";

/**
 * What the handler runs on: the database operations, and the read of the
 * authenticated client's invocation context that the Node composes from its
 * profile.
 */
export type ProjectInstructionsRequestServices = {
  readonly client: Effect.Effect<InvocationContextShowResult, NodeRuntimeError>;
  readonly database: Pick<
    ProjectInstructionsDatabaseOperations,
    "executeProjectInstructionsRequest"
  >;
};

const operatorRequired = () =>
  makeNodeRuntimeError(
    "authentication_failed",
    "A Project's instructions need an authenticated operator without an Invocation attachment.",
  );

/**
 * The actor of the authenticated operator, a person's own client. A context
 * that reports an Invocation attachment, or whose principal is not the client,
 * fails: an agent never changes the instructions it runs under, and an
 * attached principal never upgrades.
 */
export const requireOperator = (
  client: InvocationContextShowResult,
): Effect.Effect<string, NodeRuntimeError> =>
  client.attachmentUsed || client.principal.kind !== "client"
    ? Effect.fail(operatorRequired())
    : Effect.succeed(client.actorId);

/**
 * Precondition: the Node transport authenticated the profile's operator, a
 * person. Every operation, the read included, needs that operator.
 */
export const executeProjectInstructionsRequest = Effect.fn(
  "ProjectInstructions.executeRequest",
)(function* (
  services: ProjectInstructionsRequestServices,
  request: ProjectInstructionsRequest,
  invocationCredential?: Uint8Array,
): Effect.fn.Return<ProjectInstructionsResult, NodeRuntimeError> {
  if (invocationCredential !== undefined)
    return yield* Effect.fail(operatorRequired());
  const actorId = yield* requireOperator(yield* services.client);
  return yield* services.database.executeProjectInstructionsRequest(
    actorId,
    request,
  );
});
