import type {
  InboxListParameters,
  InboxListResult,
  InboxRespondParameters,
  InboxRespondResult,
  InboxSettleParameters,
  InboxSettleResult,
  InboxShowParameters,
  InboxShowResult,
  InboxSnoozeParameters,
  InboxSnoozeResult,
} from "@maiaos/protocol";

import type { LocalNodeRequestOptions } from "../request/index.js";

export type InboxClient = {
  readonly listInbox: (
    parameters: InboxListParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<InboxListResult>;
  readonly respondToInboxItem: (
    parameters: InboxRespondParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<InboxRespondResult>;
  readonly settleInboxItem: (
    parameters: InboxSettleParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<InboxSettleResult>;
  readonly showInboxItem: (
    parameters: InboxShowParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<InboxShowResult>;
  readonly snoozeInboxItem: (
    parameters: InboxSnoozeParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<InboxSnoozeResult>;
};

export {
  INBOX_AGGREGATE_TYPE,
  INBOX_SCHEMA_VERSION,
  type InboxItem,
  inboxItemSchema,
  type InboxListParameters,
  inboxListParametersSchema,
  type InboxListResult,
  inboxListResultSchema,
  type InboxRespondParameters,
  inboxRespondParametersSchema,
  type InboxRespondResult,
  inboxRespondResultSchema,
  type InboxSettleParameters,
  inboxSettleParametersSchema,
  type InboxSettleResult,
  inboxSettleResultSchema,
  type InboxShowParameters,
  inboxShowParametersSchema,
  type InboxShowResult,
  inboxShowResultSchema,
  type InboxSnoozeParameters,
  inboxSnoozeParametersSchema,
  type InboxSnoozeResult,
  inboxSnoozeResultSchema,
  MAX_INBOX_PAGE_SIZE,
} from "@maiaos/protocol";
