import type {
  InboxListParameters,
  InboxListResult,
  InboxPostParameters,
  InboxPostResult,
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
  /** A Session's own credential posts a text its person must read. */
  readonly postInboxItem: (
    parameters: InboxPostParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<InboxPostResult>;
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
  type InboxPostParameters,
  inboxPostParametersSchema,
  type InboxPostResult,
  inboxPostResultSchema,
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
  MAX_INBOX_MARKDOWN_BYTES,
  MAX_INBOX_PAGE_SIZE,
  MAX_INBOX_TITLE_LENGTH,
} from "@maiaos/protocol";
