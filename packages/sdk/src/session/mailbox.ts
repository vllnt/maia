import type {
  SessionInboxAckParameters,
  SessionInboxAckResult,
  SessionInboxCheckParameters,
  SessionInboxCheckResult,
  SessionMessageSendParameters,
  SessionMessageSendResult,
} from "@maiaos/protocol";

import { fromPromiseRequester, toPromiseClient } from "../request/effect.js";
import type {
  LocalNodeRequester,
  LocalNodeRequestOptions,
} from "../request/index.js";

import { makeSessionMailboxOperations } from "./effect.js";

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
): SessionMailboxClient =>
  toPromiseClient<SessionMailboxClient>(
    makeSessionMailboxOperations(fromPromiseRequester(request)),
  );
