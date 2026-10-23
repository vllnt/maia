import type {
  LocalNodeRequestPayload,
  LocalNodeSuccessResult,
} from "@maiaos/protocol";
import type { Effect } from "effect";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import {
  sessionInboxAckRequestDigest,
  type SessionMailboxDatabaseOperations,
  sessionMessageRequestDigest,
} from "../storage/mailbox/index.js";

export type SessionMailboxRequest = Extract<
  LocalNodeRequestPayload,
  {
    readonly method:
      "session.inbox.ack" | "session.inbox.check" | "session.message.send";
  }
>;

export const isSessionMailboxRequest = (
  request: LocalNodeRequestPayload,
): request is SessionMailboxRequest =>
  request.method === "session.inbox.ack" ||
  request.method === "session.inbox.check" ||
  request.method === "session.message.send";

/** Whose mailbox a request reaches; the Node stamps it, never the caller's parameters. */
export type SessionMailboxOwner = {
  readonly actorId: string;
  readonly sessionId: string;
  readonly workspaceId: string;
};

const sendAsOwner = (
  mailbox: SessionMailboxDatabaseOperations,
  { actorId, sessionId, workspaceId }: SessionMailboxOwner,
  {
    parameters,
  }: Extract<SessionMailboxRequest, { method: "session.message.send" }>,
): Effect.Effect<LocalNodeSuccessResult, NodeRuntimeError> =>
  mailbox.sendSessionMessage({
    actorId,
    parameters,
    requestDigest: sessionMessageRequestDigest({
      parameters,
      senderSessionId: sessionId,
      workspaceId,
    }),
    senderSessionId: sessionId,
    workspaceId,
  });

const acknowledgeAsOwner = (
  mailbox: SessionMailboxDatabaseOperations,
  { actorId, sessionId, workspaceId }: SessionMailboxOwner,
  {
    parameters,
  }: Extract<SessionMailboxRequest, { method: "session.inbox.ack" }>,
): Effect.Effect<LocalNodeSuccessResult, NodeRuntimeError> =>
  mailbox.acknowledgeSessionDelivery({
    actorId,
    parameters,
    requestDigest: sessionInboxAckRequestDigest({
      parameters,
      sessionId,
      workspaceId,
    }),
    sessionId,
    workspaceId,
  });

/** One mailbox operation as its owner Session, bound by digest to that Session and Workspace. */
export const executeSessionMailboxRequest = (
  mailbox: SessionMailboxDatabaseOperations,
  owner: SessionMailboxOwner,
  request: SessionMailboxRequest,
): Effect.Effect<LocalNodeSuccessResult, NodeRuntimeError> => {
  if (request.method === "session.message.send")
    return sendAsOwner(mailbox, owner, request);
  if (request.method === "session.inbox.check")
    return mailbox.checkSessionInbox({
      parameters: request.parameters,
      sessionId: owner.sessionId,
      workspaceId: owner.workspaceId,
    });
  return acknowledgeAsOwner(mailbox, owner, request);
};
