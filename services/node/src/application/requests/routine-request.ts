import {
  type LocalNodeSuccessResult,
  SESSION_ROLE_DENIED_ERROR_CODE,
} from "@maiaos/protocol";
import { Effect } from "effect";

import { RepositoryInspector } from "../../project-workspace/repository/index.js";
import { routineActorId } from "../../routine/index.js";
import type { RoutinePrincipal } from "../../routine/runner/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import {
  createSessionRequest,
  showSessionHolding,
  startSessionRequest,
  stopSessionRequest,
} from "../../session/application/index.js";
import { sendTurnRequest } from "../../session/turn/application/index.js";
import type { NodeDatabaseResource } from "../../storage/database/index.js";
import type {
  ControlServices,
  LocalControlRequest,
} from "../handlers/index.js";
import {
  resumeBeforeTurn,
  sessionRequestServices,
  turnRequestServices,
} from "../handlers/index.js";

/**
 * The requests a routine's scheduler makes to launch a fire's Session, to
 * resume a standing Agent's stopped home Session and to stop a finished one.
 */
export type RoutineScheduledRequest = Extract<
  LocalControlRequest,
  {
    readonly method:
      | "session.create"
      | "session.resume"
      | "session.show"
      | "session.start"
      | "session.stop"
      | "turn.send"
      | "workspace.list";
  }
>;

/** A launch names a Workspace and an Agent, executor or Connection; roles, definitions and worktrees need a person. */
const LAUNCH_CREATE_FIELDS: ReadonlySet<string> = new Set([
  "agentId",
  "commandId",
  "connectionId",
  "executor",
  "expectedRevision",
  "model",
  "workspaceId",
]);

const outOfScope = () =>
  Effect.fail(
    makeNodeRuntimeError(
      SESSION_ROLE_DENIED_ERROR_CODE,
      "A routine acts only within its fire's Project and Session.",
    ),
  );

const inScope = (allowed: boolean): Effect.Effect<void, NodeRuntimeError> =>
  allowed ? Effect.void : outOfScope();

/** A launch creates in a Workspace of its Project, with no role, definition, worktree or title. */
const authorizeCreate = (
  database: Pick<NodeDatabaseResource, "showWorkspace">,
  principal: RoutinePrincipal,
  request: Extract<RoutineScheduledRequest, { method: "session.create" }>,
): Effect.Effect<void, NodeRuntimeError> =>
  Object.keys(request.parameters).every((field) =>
    LAUNCH_CREATE_FIELDS.has(field),
  )
    ? database
        .showWorkspace(request.parameters.workspaceId)
        .pipe(
          Effect.flatMap(({ workspace }) =>
            inScope(workspace.projectId === principal.projectId),
          ),
        )
    : outOfScope();

/** Admits a request that stays inside the principal's Project, or its Session once the fire has one. */
const authorize = (
  database: Pick<NodeDatabaseResource, "showWorkspace">,
  principal: RoutinePrincipal,
  request: RoutineScheduledRequest,
): Effect.Effect<void, NodeRuntimeError> => {
  if (request.method === "session.create")
    return authorizeCreate(database, principal, request);
  if (request.method === "workspace.list")
    return inScope(request.parameters.projectId === principal.projectId);
  return inScope(
    principal.sessionId !== undefined &&
      request.parameters.sessionId === principal.sessionId,
  );
};

const dispatch = Effect.fn("LocalControl.dispatchRoutine")(function* (
  services: ControlServices,
  principal: RoutinePrincipal,
  request: RoutineScheduledRequest,
): Effect.fn.Return<
  LocalNodeSuccessResult,
  NodeRuntimeError,
  RepositoryInspector
> {
  const actorId = routineActorId(principal);
  const sessions = sessionRequestServices(services, yield* RepositoryInspector);
  const turns = turnRequestServices(services);
  switch (request.method) {
    case "session.create":
      return yield* createSessionRequest(sessions, request, { actorId });
    case "session.resume":
      return yield* resumeBeforeTurn(services, sessions)(request, actorId);
    case "session.show":
      return yield* showSessionHolding(services.database, request.parameters);
    case "session.start":
      return yield* startSessionRequest(sessions, request, actorId);
    case "session.stop":
      return yield* stopSessionRequest(sessions, request, actorId);
    case "turn.send":
      return yield* sendTurnRequest(turns, request, actorId);
    case "workspace.list":
      return yield* services.database.listWorkspaces(request.parameters);
  }
});

/**
 * Runs one scheduler request as the routine, not the operator: it must stay in
 * the fire's Project and Session, and the receipt it records names
 * `routineActorId`. Holds, guards and revisions apply as for any client.
 */
export const executeRoutinePrincipalRequest = (
  services: ControlServices,
  principal: RoutinePrincipal,
  request: RoutineScheduledRequest,
) =>
  authorize(services.database, principal, request).pipe(
    Effect.andThen(dispatch(services, principal, request)),
  );
