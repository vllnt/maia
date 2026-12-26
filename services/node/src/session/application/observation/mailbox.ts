import type {
  LocalNodeRequestPayload,
  LocalNodeSuccessResult,
  SessionMessageSendResult,
} from "@maiaos/protocol";
import { Cause, Effect } from "effect";

import type { NodeRuntimeError } from "../../../runtime/errors/index.js";
import {
  sessionInboxAckRequestDigest,
  type SessionMailboxDatabaseOperations,
  sessionMessageRequestDigest,
} from "../../storage/mailbox/index.js";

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

/**
 * Wakes the recipient of a new message (B4). Its refusal is the recipient's
 * state, not the sender's failure: the message is already stored.
 */
export type NotifyMessageRecipient = (
  recipientSessionId: string,
  messageId: string,
) => Effect.Effect<unknown, NodeRuntimeError>;

/** The mailbox store, and how a new message wakes its recipient where the Node does. */
export type SessionMailboxServices = {
  readonly mailbox: SessionMailboxDatabaseOperations;
  readonly notify?: NotifyMessageRecipient;
};

/** Whose mailbox a request reaches; the Node stamps it, never the caller's parameters. */
export type SessionMailboxOwner = {
  readonly actorId: string;
  readonly sessionId: string;
  readonly workspaceId: string;
};

const notifyRecipient = (
  notify: NotifyMessageRecipient | undefined,
  { delivery, message }: SessionMessageSendResult,
) =>
  notify === undefined || delivery !== "new"
    ? Effect.void
    : notify(message.recipientSessionId, message.id).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning(
            "maia.node.message_wake_refused",
            new Map<string, unknown>([
              ["cause", Cause.pretty(cause)],
              ["sessionId", message.recipientSessionId],
            ]),
          ),
        ),
      );

const sendAsOwner = (
  { mailbox, notify }: SessionMailboxServices,
  { actorId, sessionId, workspaceId }: SessionMailboxOwner,
  {
    parameters,
  }: Extract<SessionMailboxRequest, { method: "session.message.send" }>,
): Effect.Effect<LocalNodeSuccessResult, NodeRuntimeError> =>
  mailbox
    .sendSessionMessage({
      actorId,
      parameters,
      requestDigest: sessionMessageRequestDigest({
        parameters,
        senderSessionId: sessionId,
        workspaceId,
      }),
      senderSessionId: sessionId,
      workspaceId,
    })
    .pipe(Effect.tap((sent) => notifyRecipient(notify, sent)));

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

/**
 * One mailbox operation as its owner Session, bound by digest to that Session
 * and Workspace. A new message wakes its recipient through `notify`.
 */
export const executeSessionMailboxRequest = (
  services: SessionMailboxServices,
  owner: SessionMailboxOwner,
  request: SessionMailboxRequest,
): Effect.Effect<LocalNodeSuccessResult, NodeRuntimeError> => {
  const { mailbox } = services;
  if (request.method === "session.message.send")
    return sendAsOwner(services, owner, request);
  if (request.method === "session.inbox.check")
    return mailbox.checkSessionInbox({
      parameters: request.parameters,
      sessionId: owner.sessionId,
      workspaceId: owner.workspaceId,
    });
  return acknowledgeAsOwner(mailbox, owner, request);
};
