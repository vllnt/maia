import { Effect } from "effect";

import { isApprovalRequest } from "../../approval/index.js";
import {
  type GoalRequest,
  isGoalRequest,
  steerChangedGoal,
} from "../../goal/index.js";
import type { SessionControlRequest } from "../../runtime/node-api/request/index.js";
import type { SessionPrincipal } from "../../session-credential/index.js";

import {
  type ChildCreateRequest,
  type ChildDriveRequest,
  type ChildQueueRequest,
  roleDenied,
  sessionActorId,
  type SessionPrincipalServices,
} from "./services.js";

const CHILD_QUEUE_METHODS: ReadonlySet<string> = new Set([
  "turn.cancel",
  "turn.queue.edit",
  "turn.queue.list",
  "turn.queue.promote",
]);

export const isChildQueueRequest = (
  request: SessionControlRequest,
): request is ChildQueueRequest => CHILD_QUEUE_METHODS.has(request.method);

export const isChildDriveRequest = (
  request: SessionControlRequest,
): request is ChildDriveRequest =>
  isChildQueueRequest(request) ||
  request.method === "session.show" ||
  request.method === "session.start" ||
  request.method === "session.stop" ||
  request.method === "turn.send";

/**
 * A child stays in its parent's Workspace; with a base ref the Node gives it
 * its own writable worktree there. The depth and live-children guards and the
 * Connection's Session cap still bound it (D-151).
 */
export const createChild = (
  services: SessionPrincipalServices,
  principal: SessionPrincipal,
  request: ChildCreateRequest,
) =>
  request.parameters.workspaceId === principal.workspaceId
    ? services.createChild(request, {
        actorId: sessionActorId(principal),
        parentSessionId: principal.sessionId,
      })
    : roleDenied(principal, "creates children in its own Workspace only.");

/**
 * Passes for a direct child of the principal. A Session that is not its
 * child, or does not exist, is `role_denied` alike, so a refusal reveals
 * nothing about other Sessions.
 */
export const requireOwnChild = (
  services: SessionPrincipalServices,
  principal: SessionPrincipal,
  sessionId: string,
) =>
  services
    .readLineage(sessionId)
    .pipe(
      Effect.flatMap(({ parentSessionId }) =>
        parentSessionId === principal.sessionId
          ? Effect.void
          : roleDenied(principal, "reaches its own child Sessions only."),
      ),
    );

/**
 * A turn belongs to its Session, so reading it takes that Session to be the
 * principal's child. An unknown turn is `role_denied` too, like an unknown child.
 */
const showChildTurn = (
  services: SessionPrincipalServices,
  principal: SessionPrincipal,
  turnId: string,
) =>
  services.showTurn(turnId).pipe(
    Effect.catchIf(
      (error) => error.code === "resource_not_found",
      () => roleDenied(principal, "reaches its own child Sessions only."),
    ),
    Effect.tap((shown) =>
      requireOwnChild(services, principal, shown.turn.sessionId),
    ),
  );

/**
 * A child's turn, read by its parent: a child through any parent link, the
 * person's spawn or delegation as much as the parent's own create, since each
 * wakes the parent with the turn's ID. Steering a child keeps to the children
 * the parent created (`showChildTurn`).
 */
const readChildTurn = (
  services: SessionPrincipalServices,
  principal: SessionPrincipal,
  turnId: string,
) => {
  const denied = () =>
    roleDenied(principal, "reaches its own child Sessions only.");
  return services.showTurn(turnId).pipe(
    Effect.catchIf((error) => error.code === "resource_not_found", denied),
    Effect.tap((shown) =>
      services
        .showSession(shown.turn.sessionId)
        .pipe(
          Effect.flatMap(({ session }) =>
            session.parentSessionId === principal.sessionId
              ? Effect.void
              : denied(),
          ),
        ),
    ),
  );
};

/** An orchestrator shows, starts, steers and stops its own children, and changes their queues, and no other Session. */
export const driveChild = (
  services: SessionPrincipalServices,
  principal: SessionPrincipal,
  request: ChildDriveRequest,
) =>
  ("turnId" in request.parameters
    ? showChildTurn(services, principal, request.parameters.turnId)
    : requireOwnChild(services, principal, request.parameters.sessionId)
  ).pipe(
    Effect.andThen(services.driveChild(request, sessionActorId(principal))),
  );

type ApprovalRequest = Extract<
  SessionControlRequest,
  { readonly method: `approval.${string}` }
>;

/**
 * Passes for an approval of a child's Session. The owner comes first and
 * the record second, so a foreign or unknown approval is `role_denied` alike
 * and its record is never read.
 */
const requireChildApproval = (
  services: SessionPrincipalServices,
  principal: SessionPrincipal,
  approvalId: string,
) =>
  services.approvals.sessionOf(approvalId).pipe(
    Effect.catchIf(
      (error) => error.code === "resource_not_found",
      () => roleDenied(principal, "reaches its own child Sessions only."),
    ),
    Effect.flatMap((sessionId) =>
      requireOwnChild(services, principal, sessionId),
    ),
    Effect.andThen(services.approvals.show(approvalId)),
  );

/**
 * A supervising orchestrator reads its children's approvals and answers their
 * questions (D-186), which is all it may do with them: the digest, expiry and replay checks are
 * the ones a person meets, and the receipt names the Session.
 */
const superviseChildApproval = (
  services: SessionPrincipalServices,
  principal: SessionPrincipal,
  request: ApprovalRequest,
) => {
  if (request.method === "approval.list") {
    const { sessionId } = request.parameters;
    return sessionId === undefined
      ? roleDenied(principal, "lists approvals of one child Session at a time.")
      : requireOwnChild(services, principal, sessionId).pipe(
          Effect.andThen(services.approvals.list(request.parameters)),
        );
  }
  if (request.method === "approval.show")
    return requireChildApproval(
      services,
      principal,
      request.parameters.approvalId,
    );
  const { parameters } = request;
  return requireChildApproval(services, principal, parameters.approvalId).pipe(
    Effect.flatMap(({ approval }) =>
      approval.kind === "question" && parameters.decision === "answer"
        ? services.approvals.respond(sessionActorId(principal), parameters)
        : roleDenied(principal, "answers its child Sessions' questions only."),
    ),
  );
};

/**
 * The goal of one of the principal's own children, read or changed as its
 * parent (D-334): the receipt and a marked line name the parent. Its own goal
 * and any other Session's are `role_denied` alike, so the Session never
 * marks its own work done.
 */
const executeChildGoal = (
  services: SessionPrincipalServices,
  principal: SessionPrincipal,
  request: Exclude<GoalRequest, { readonly method: "goal.list" }>,
) =>
  services.showSession(request.parameters.sessionId).pipe(
    Effect.catchIf(
      (error) => error.code === "resource_not_found",
      () => roleDenied(principal, "reaches its own child Sessions only."),
    ),
    Effect.flatMap(({ session }) =>
      session.parentSessionId === principal.sessionId
        ? services.goals
            .executeGoalRequest(
              sessionActorId(principal),
              request,
              principal.sessionId,
            )
            .pipe(
              Effect.flatMap((result) =>
                steerChangedGoal(services.steerGoal, request, result),
              ),
            )
        : roleDenied(
            principal,
            "reaches the goals of its own child Sessions only.",
          ),
    ),
  );

/** A child's goal or approval, read or answered by its orchestrator, or its turn, read by its parent; any other operation is not the role's. */
export const readOrSuperviseChild = (
  services: SessionPrincipalServices,
  principal: SessionPrincipal,
  request: SessionControlRequest,
) => {
  if (isGoalRequest(request) && request.method !== "goal.list")
    return executeChildGoal(services, principal, request);
  if (isApprovalRequest(request))
    return superviseChildApproval(services, principal, request);
  return request.method === "turn.show"
    ? readChildTurn(services, principal, request.parameters.turnId)
    : roleDenied(principal, `does not allow ${request.method}.`);
};
