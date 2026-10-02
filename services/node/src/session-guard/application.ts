import type {
  LocalNodeRequestPayload,
  ProjectGuardConfirmResult,
  ProjectGuardPreviewResult,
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
  request.method === "project.guard.confirm" ||
  request.method === "project.guard.preview" ||
  request.method === "project.guard.show";

const OPERATOR_ACTOR_ID = "actor_local_user";

/**
 * Precondition: the transport authenticated the operator. A Session
 * credential never reaches `preview` or `confirm`; its role gate allows
 * `show` of its own Project and of no other.
 */
export const executeProjectGuardRequest = (
  database: ProjectGuardDatabaseOperations,
  request: ProjectGuardRequest,
): Effect.Effect<
  | ProjectGuardConfirmResult
  | ProjectGuardPreviewResult
  | ProjectGuardShowResult,
  NodeRuntimeError
> => {
  if (request.method === "project.guard.show")
    return database.showProjectGuard(request.parameters.projectId);
  return request.method === "project.guard.preview"
    ? database.previewProjectGuard({
        actorId: OPERATOR_ACTOR_ID,
        parameters: request.parameters,
      })
    : database.confirmProjectGuard({
        actorId: OPERATOR_ACTOR_ID,
        parameters: request.parameters,
      });
};
