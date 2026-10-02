import {
  sessionInboxAckResultSchema,
  sessionInboxCheckResultSchema,
  sessionMessageSendResultSchema,
} from "@maiaos/protocol";

import type {
  EffectClient,
  LocalNodeEffectRequester,
} from "../request/effect.js";

import type { SessionMailboxClient } from "./mailbox.js";

export const makeSessionMailboxOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): EffectClient<SessionMailboxClient, TError> => ({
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
