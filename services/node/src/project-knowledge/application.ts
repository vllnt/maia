import type { InvocationContextShowResult } from "@maiaos/protocol";
import { Effect } from "effect";

import { showAuthenticatedClientContext } from "../invocation-context/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";
import type { PreviewProofs } from "../session/preview-proof/index.js";

import type { ProjectKnowledgeDatabaseOperations } from "./database-operations.js";
import type {
  ProjectKnowledgeOperatorResult,
  ProjectKnowledgeRequest,
} from "./stored/index.js";

export type ProjectKnowledgeRequestServices = {
  readonly database: Pick<
    ProjectKnowledgeDatabaseOperations,
    "executeProjectKnowledgeRequest"
  > & { readonly previewProofs: PreviewProofs };
  readonly profile: string;
};

const operatorRequired = () =>
  makeNodeRuntimeError(
    "authentication_failed",
    "Project knowledge changes and listings need an authenticated operator without an Invocation attachment.",
  );

const sessionRequired = () =>
  makeNodeRuntimeError(
    "authentication_failed",
    "A Project knowledge search runs in a Session of the Project, with that Session's credential.",
  );

/** An operator is a person's Client, never a Session and never an Invocation attachment. */
export const isOperator = (
  context: Pick<InvocationContextShowResult, "attachmentUsed" | "principal">,
): boolean => !context.attachmentUsed && context.principal.kind === "client";

/**
 * Precondition: the Node transport authenticated the profile's operator, a
 * person. Every operator operation needs that operator, so an agent never
 * changes its Project's knowledge and an attached principal is never
 * upgraded. The search belongs to a Session of the Project and never runs here.
 */
export const executeProjectKnowledgeRequest = Effect.fn(
  "ProjectKnowledge.executeRequest",
)(function* (
  services: ProjectKnowledgeRequestServices,
  request: ProjectKnowledgeRequest,
  invocationCredential?: Uint8Array,
): Effect.fn.Return<ProjectKnowledgeOperatorResult, NodeRuntimeError> {
  if (request.method === "project.knowledge.search")
    return yield* Effect.fail(sessionRequired());
  if (invocationCredential !== undefined)
    return yield* Effect.fail(operatorRequired());
  const client = yield* showAuthenticatedClientContext(services.profile);
  if (!isOperator(client)) return yield* Effect.fail(operatorRequired());
  return yield* services.database.executeProjectKnowledgeRequest({
    actorId: client.actorId,
    previewProofs: services.database.previewProofs,
    request,
  });
});
