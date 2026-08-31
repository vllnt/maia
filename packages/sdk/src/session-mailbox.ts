import {
  type SessionInboxAckParameters,
  type SessionInboxAckResult,
  sessionInboxAckResultSchema,
  type SessionInboxCheckParameters,
  type SessionInboxCheckResult,
  sessionInboxCheckResultSchema,
  type SessionMessageSendParameters,
  type SessionMessageSendResult,
  sessionMessageSendResultSchema,
} from "@maiaos/protocol";

import type {
  LocalNodeRequester,
  LocalNodeRequestOptions,
} from "./request-options.js";

export type SessionMailboxClient = {
  readonly acknowledgeSessionDelivery: (
    parameters: SessionInboxAckParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<SessionInboxAckResult>;
  readonly checkSessionInbox: (
    parameters: SessionInboxCheckParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<SessionInboxCheckResult>;
  readonly sendSessionMessage: (
    parameters: SessionMessageSendParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<SessionMessageSendResult>;
};

export const makeSessionMailboxClient = (
  request: LocalNodeRequester,
): SessionMailboxClient => ({
  acknowledgeSessionDelivery: (parameters, options) =>
    request(
      { method: "session.inbox.ack", parameters },
      sessionInboxAckResultSchema,
      options,
    ),
  checkSessionInbox: (parameters, options) =>
    request(
      { method: "session.inbox.check", parameters },
      sessionInboxCheckResultSchema,
      options,
    ),
  sendSessionMessage: (parameters, options) =>
    request(
      { method: "session.message.send", parameters },
      sessionMessageSendResultSchema,
      options,
    ),
});
