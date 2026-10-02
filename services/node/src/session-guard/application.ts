import type {
  LocalNodeRequestPayload,
  ProjectGuardSetResult,
  ProjectGuardShowResult,
} from "@maiaos/protocol";
import type { Effect } from "effect";

import type { NodeRuntimeError } from "../runtime/errors/index.js";

import type { ProjectGuardDatabaseOperations } from "./database-operations.js";

export type ProjectGuardRequest = Extract<
  LocalNodeRequestPayload,
  { readonly method: `project.guard.${string}` }
>;

export const isProjectGuardRequest = (
  request: LocalNodeRequestPayload,
): request is ProjectGuardRequest =>
  request.method === "project.guard.set" ||
  request.method === "project.guard.show";

const OPERATOR_ACTOR_ID = "actor_local_user";

/**
 * Precondition: the transport authenticated the operator. A Session
 * credential never reaches `set`; its role gate allows `show` of its own
 * Project and of no other.
 */
export const executeProjectGuardRequest = (
  database: ProjectGuardDatabaseOperations,
  request: ProjectGuardRequest,
): Effect.Effect<
  ProjectGuardSetResult | ProjectGuardShowResult,
  NodeRuntimeError
> =>
  request.method === "project.guard.show"
    ? database.showProjectGuard(request.parameters.projectId)
    : database.setProjectGuard({
        actorId: OPERATOR_ACTOR_ID,
        parameters: request.parameters,
      });
