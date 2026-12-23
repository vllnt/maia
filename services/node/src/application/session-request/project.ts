import type { SessionListResult } from "@maiaos/protocol";
import { Effect } from "effect";

import type { SessionControlRequest } from "../../runtime/node-api/request/index.js";
import { listSessionsWithAttention } from "../../session/application/index.js";
import type { SessionPrincipal } from "../../session-credential/index.js";

import {
  roleDenied,
  type RoutineReadRequest,
  sessionActorId,
  type SessionPrincipalServices,
} from "./services.js";

/**
 * A Session principal lists its whole Project, but `approval.show` denies it
 * its siblings' and parent's prompts, so a listing carries each Session's
 * status and never the prompt behind it. Its board is its own Workspace's,
 * so a Session in another Workspace lists without its held tasks.
 */
const withinReach = (
  page: SessionListResult,
  workspaceId: string,
): SessionListResult => ({
  ...page,
  items: page.items.map(
    ({ heldTaskCount, heldTasks, prompt: _, ...session }) =>
      session.workspaceId === workspaceId &&
      heldTaskCount !== undefined &&
      heldTasks !== undefined
        ? { ...session, heldTaskCount, heldTasks }
        : session,
  ),
});

export const listProjectSessions = (
  services: SessionPrincipalServices,
  principal: SessionPrincipal,
  request: Extract<SessionControlRequest, { readonly method: "session.list" }>,
) => {
  const projectId = principal.projectId;
  if (typeof projectId !== "string" || projectId.length === 0)
    return roleDenied(principal, "has no resolved Project scope.");
  if (
    request.parameters.projectId !== undefined &&
    request.parameters.projectId !== projectId
  )
    return roleDenied(principal, "lists Sessions in its own Project only.");
  return listSessionsWithAttention(services.sessions, {
    ...request.parameters,
    projectId,
  }).pipe(Effect.map((page) => withinReach(page, principal.workspaceId)));
};

const showOwnProjectGuard = (
  services: SessionPrincipalServices,
  principal: SessionPrincipal,
  request: Extract<
    SessionControlRequest,
    { readonly method: "project.guard.show" }
  >,
) =>
  request.parameters.projectId === principal.projectId
    ? services.showProjectGuard(principal.projectId)
    : roleDenied(principal, "reads its own Project's guards only.");

/**
 * A Session searches its own Project's knowledge files and no other's. The
 * Project comes from the credential; a `projectId` parameter has to agree
 * with it, and any other is `role_denied`.
 */
const searchOwnProjectKnowledge = (
  services: SessionPrincipalServices,
  principal: SessionPrincipal,
  request: Extract<
    SessionControlRequest,
    { readonly method: "project.knowledge.search" }
  >,
) =>
  request.parameters.projectId === undefined ||
  request.parameters.projectId === principal.projectId
    ? services.searchProjectKnowledge(principal.projectId, request.parameters)
    : roleDenied(principal, "searches its own Project's knowledge only.");

/**
 * A Session searches the titles and messages of its own Project's Sessions
 * and no other's (SEARCH-ALL-NODES). The Project comes from the credential; a
 * `projectId` parameter has to agree with it, and any other is `role_denied`.
 */
const searchOwnProjectSessions = (
  services: SessionPrincipalServices,
  principal: SessionPrincipal,
  request: Extract<
    SessionControlRequest,
    { readonly method: "session.search" }
  >,
) => {
  const projectId = principal.projectId;
  if (typeof projectId !== "string" || projectId.length === 0)
    return roleDenied(principal, "has no resolved Project scope.");
  return request.parameters.projectId === undefined ||
    request.parameters.projectId === projectId
    ? services.searchSessions({ ...request.parameters, projectId })
    : roleDenied(principal, "searches its own Project's Sessions only.");
};

const isRoutineReadRequest = (
  request: SessionControlRequest,
): request is RoutineReadRequest =>
  request.method === "routine.list" ||
  request.method === "routine.runs" ||
  request.method === "routine.show";

const OWN_ROUTINES = "reads its own Project's routines only.";

/**
 * A routine of the principal's own Project, shown. Another Project's and an
 * unknown one are `role_denied` alike, so a refusal reveals nothing.
 */
const showOwnRoutine = (
  services: SessionPrincipalServices,
  principal: SessionPrincipal,
  routineId: string,
) =>
  services
    .readRoutines(sessionActorId(principal), {
      method: "routine.show",
      parameters: { routineId },
    })
    .pipe(
      Effect.catchIf(
        (error) => error.code === "resource_not_found",
        () => roleDenied(principal, OWN_ROUTINES),
      ),
      Effect.filterOrElse(
        (shown) =>
          shown.method === "routine.show" &&
          shown.routine.template.projectId === principal.projectId,
        () => roleDenied(principal, OWN_ROUTINES),
      ),
    );

/** The routine list of the Session's own Project, never another's. */
const listOwnRoutines = (
  services: SessionPrincipalServices,
  principal: SessionPrincipal,
  request: Extract<RoutineReadRequest, { readonly method: "routine.list" }>,
) =>
  (request.parameters.projectId ?? principal.projectId) === principal.projectId
    ? services.readRoutines(sessionActorId(principal), {
        ...request,
        parameters: { ...request.parameters, projectId: principal.projectId },
      })
    : roleDenied(principal, OWN_ROUTINES);

/**
 * A Session reads its own Project's routines as a person does: the list
 * holds that Project's alone, and it shows one routine, or lists its runs,
 * once the routine proves to be the Project's.
 */
const readOwnRoutines = (
  services: SessionPrincipalServices,
  principal: SessionPrincipal,
  request: RoutineReadRequest,
) => {
  const { projectId } = principal;
  if (typeof projectId !== "string" || projectId.length === 0)
    return roleDenied(principal, "has no resolved Project scope.");
  if (request.method === "routine.list")
    return listOwnRoutines(services, principal, request);
  const { routineId } = request.parameters;
  if (routineId === undefined)
    return roleDenied(
      principal,
      "reads the runs of one routine of its own Project at a time.",
    );
  const shown = showOwnRoutine(services, principal, routineId);
  return request.method === "routine.show"
    ? shown
    : shown.pipe(
        Effect.andThen(
          services.readRoutines(sessionActorId(principal), request),
        ),
      );
};

/**
 * The goals of the Session's own Project it may read: its own and, for an
 * orchestrator, its children's. Another Project is `role_denied`.
 */
const listOwnGoals = (
  services: SessionPrincipalServices,
  principal: SessionPrincipal,
  request: Extract<SessionControlRequest, { readonly method: "goal.list" }>,
) =>
  principal.projectId.length > 0 &&
  request.parameters.projectId === principal.projectId
    ? services.goals.listSessionGoals(
        {
          kind: "session",
          role: principal.role,
          sessionId: principal.sessionId,
        },
        request.parameters,
      )
    : roleDenied(principal, "lists its own Project's goals only.");

/** A read of the Session's own Project: its guards, knowledge, goals or routines. */
export const readOwnProject = (
  services: SessionPrincipalServices,
  principal: SessionPrincipal,
  request: SessionControlRequest,
) => {
  if (request.method === "project.guard.show")
    return showOwnProjectGuard(services, principal, request);
  if (request.method === "project.knowledge.search")
    return searchOwnProjectKnowledge(services, principal, request);
  if (request.method === "session.search")
    return searchOwnProjectSessions(services, principal, request);
  if (request.method === "goal.list")
    return listOwnGoals(services, principal, request);
  return isRoutineReadRequest(request)
    ? readOwnRoutines(services, principal, request)
    : undefined;
};
