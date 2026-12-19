import type {
  SessionInboxAckParameters,
  SessionInboxAckResult,
  SessionInboxCheckParameters,
  SessionInboxCheckResult,
  SessionMessageSendParameters,
  SessionMessageSendResult,
} from "@maiaos/protocol";

import type { LocalNodeRequestOptions } from "../request/index.js";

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
