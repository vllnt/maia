import { Effect } from "effect";

import { executeSessionBoardRequest } from "../../board/index.js";
import type { BrowserRequest } from "../../browser/index.js";
import type { PortLeaseRequest } from "../../port-lease/index.js";
import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import type { SessionControlRequest } from "../../runtime/node-api/request/index.js";
import { executeSessionMailboxRequest } from "../../session/application/index.js";
import {
  executeSessionBackgroundRequest,
  type SessionBackgroundRequest,
} from "../../session/background/index.js";
import type { SessionPrincipal } from "../../session-credential/index.js";
import { executeOwnTriggers } from "../session-triggers/index.js";

import { requireOwnChild } from "./child.js";
import {
  roleDenied,
  sessionActorId,
  type SessionPrincipalServices,
} from "./services.js";

/** A Session drives its own browser; receipts name the Session. */
export const executeOwnBrowser = (
  services: SessionPrincipalServices,
  principal: SessionPrincipal,
  request: BrowserRequest,
) =>
  services.browser === undefined
    ? Effect.fail(
        makeNodeRuntimeError(
          "browser_not_installed",
          "This Node runs no browser.",
        ),
      )
    : services.browser.execute(
        { actorId: sessionActorId(principal), sessionId: principal.sessionId },
        request,
      );

export const executePortLease = (
  services: SessionPrincipalServices,
  principal: SessionPrincipal,
  request: PortLeaseRequest,
) =>
  services.portLeases === undefined
    ? Effect.fail(
        makeNodeRuntimeError(
          "command_not_implemented",
          "This Node does not lease ports.",
        ),
      )
    : services.portLeases.execute(
        {
          actorId: sessionActorId(principal),
          principalId: principal.sessionId,
          sessionId: principal.sessionId,
        },
        request,
      );

/** The Session's own mailbox, as the Session. */
export const executeOwnMailbox = (
  services: SessionPrincipalServices,
  principal: SessionPrincipal,
  request: Parameters<typeof executeSessionMailboxRequest>[2],
) =>
  executeSessionMailboxRequest(
    {
      mailbox: services.mailbox,
      ...(services.notifyMessageRecipient === undefined
        ? {}
        : { notify: services.notifyMessageRecipient }),
    },
    {
      actorId: sessionActorId(principal),
      sessionId: principal.sessionId,
      workspaceId: principal.workspaceId,
    },
    request,
  );

/** A board call as the Session, under its own actor. */
export const executeOwnBoard = (
  services: SessionPrincipalServices,
  principal: SessionPrincipal,
  request: Parameters<typeof executeSessionBoardRequest>[2],
) =>
  executeSessionBoardRequest(
    services.board,
    { ...principal, actorId: sessionActorId(principal) },
    request,
  );

export const isBackgroundRequest = (
  request: SessionControlRequest,
): request is SessionBackgroundRequest =>
  request.method.startsWith("session.background.");

/** A mark names the Session itself; a list, the Session or its own child; a stop, its own child. */
const admitBackground = (
  services: SessionPrincipalServices,
  principal: SessionPrincipal,
  request: SessionBackgroundRequest,
) => {
  const own = request.parameters.sessionId === principal.sessionId;
  if (request.method === "session.background.mark")
    return own
      ? Effect.void
      : roleDenied(principal, "marks its own background jobs only.");
  if (request.method === "session.background.list" && own) return Effect.void;
  return requireOwnChild(services, principal, request.parameters.sessionId);
};

/**
 * A Session lists its own background jobs and its children's, marks its
 * own, and stops one of a child's; receipts name the Session.
 */
export const executeBackground = (
  services: SessionPrincipalServices,
  principal: SessionPrincipal,
  request: SessionBackgroundRequest,
) => {
  return admitBackground(services, principal, request).pipe(
    Effect.andThen(
      executeSessionBackgroundRequest(
        services.background,
        sessionActorId(principal),
        request,
      ),
    ),
  );
};

/** The triggers the Session arms on itself, as the Session. */
export const executeTriggers = (
  services: SessionPrincipalServices,
  principal: SessionPrincipal,
  request: Parameters<typeof executeOwnTriggers>[2],
) =>
  executeOwnTriggers(
    services.triggers,
    {
      actorId: sessionActorId(principal),
      deny: (scope) => roleDenied(principal, scope),
      projectId: principal.projectId,
      sessionId: principal.sessionId,
    },
    request,
  );
