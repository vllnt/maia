import type { InvocationContextShowResult } from "@maiaos/protocol";
import { Effect } from "effect";

import type { NodeRuntimeError } from "../runtime/errors/index.js";

import type { ProjectPageDatabaseOperations } from "./database-operations.js";
import { operatorPageCaller, operatorRequired } from "./home/index.js";
import type { ProjectPageRequest, ProjectPageResult } from "./stored/index.js";

export type ProjectPageRequestServices = {
  /** The authenticated client's invocation context, which the Node composes from its profile. */
  readonly client: Effect.Effect<InvocationContextShowResult, NodeRuntimeError>;
  readonly database: Pick<
    ProjectPageDatabaseOperations,
    "executeProjectPageRequest"
  >;
};

/**
 * Precondition: the Node transport authenticated the profile's operator, a
 * person. The Node refuses a Session credential here; a Session's own
 * credential reaches the Pages through `executeSessionPageRequest`.
 */
export const executeProjectPageRequest = Effect.fn(
  "ProjectPage.executeRequest",
)(function* (
  services: ProjectPageRequestServices,
  request: ProjectPageRequest,
  invocationCredential?: Uint8Array,
): Effect.fn.Return<ProjectPageResult, NodeRuntimeError> {
  if (invocationCredential !== undefined)
    return yield* Effect.fail(operatorRequired());
  const caller = yield* operatorPageCaller(yield* services.client);
  return yield* services.database.executeProjectPageRequest(caller, request);
});
