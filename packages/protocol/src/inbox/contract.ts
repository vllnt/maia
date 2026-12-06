import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import {
  BOT_CONFIRMATION_TTL_MILLISECONDS as confirmationTtl,
  INBOX_AGGREGATE_TYPE as aggregateType,
  INBOX_SCHEMA_VERSION as schemaVersion,
  inboxConfirmationEffectSchema,
  inboxItemEffectSchema,
  inboxListParametersEffectSchema,
  inboxListResultEffectSchema,
  inboxMustReadPostedEffectSchema,
  inboxPostParametersEffectSchema,
  inboxPostResultEffectSchema,
  inboxRespondParametersEffectSchema,
  inboxRespondResultEffectSchema,
  inboxSettleParametersEffectSchema,
  inboxSettleResultEffectSchema,
  inboxShowParametersEffectSchema,
  inboxShowResultEffectSchema,
  inboxSnoozeParametersEffectSchema,
  inboxSnoozeResultEffectSchema,
  MAX_INBOX_MARKDOWN_BYTES as maximumMarkdownBytes,
  MAX_INBOX_PAGE_SIZE as maximumPageSize,
  MAX_INBOX_TITLE_LENGTH as maximumTitleLength,
} from "./effect-schema.js";

export const inboxItemSchema = makeEffectRuntimeSchema(inboxItemEffectSchema);
export type InboxItem = InferRuntimeSchema<typeof inboxItemSchema>;

export const inboxConfirmationSchema = makeEffectRuntimeSchema(
  inboxConfirmationEffectSchema,
);
export type InboxConfirmation = InferRuntimeSchema<
  typeof inboxConfirmationSchema
>;

export const inboxListParametersSchema = makeEffectRuntimeSchema(
  inboxListParametersEffectSchema,
);
export type InboxListParameters = InferRuntimeSchema<
  typeof inboxListParametersSchema
>;

export const inboxListResultSchema = makeEffectRuntimeSchema(
  inboxListResultEffectSchema,
);
export type InboxListResult = InferRuntimeSchema<typeof inboxListResultSchema>;

export const inboxMustReadPostedSchema = makeEffectRuntimeSchema(
  inboxMustReadPostedEffectSchema,
);

export const inboxPostParametersSchema = makeEffectRuntimeSchema(
  inboxPostParametersEffectSchema,
);
export type InboxPostParameters = InferRuntimeSchema<
  typeof inboxPostParametersSchema
>;

export const inboxPostResultSchema = makeEffectRuntimeSchema(
  inboxPostResultEffectSchema,
);
export type InboxPostResult = InferRuntimeSchema<typeof inboxPostResultSchema>;

export const inboxShowParametersSchema = makeEffectRuntimeSchema(
  inboxShowParametersEffectSchema,
);
export type InboxShowParameters = InferRuntimeSchema<
  typeof inboxShowParametersSchema
>;

export const inboxShowResultSchema = makeEffectRuntimeSchema(
  inboxShowResultEffectSchema,
);
export type InboxShowResult = InferRuntimeSchema<typeof inboxShowResultSchema>;

export const inboxRespondParametersSchema = makeEffectRuntimeSchema(
  inboxRespondParametersEffectSchema,
);
export type InboxRespondParameters = InferRuntimeSchema<
  typeof inboxRespondParametersSchema
>;

export const inboxRespondResultSchema = makeEffectRuntimeSchema(
  inboxRespondResultEffectSchema,
);
export type InboxRespondResult = InferRuntimeSchema<
  typeof inboxRespondResultSchema
>;

export const inboxSettleParametersSchema = makeEffectRuntimeSchema(
  inboxSettleParametersEffectSchema,
);
export type InboxSettleParameters = InferRuntimeSchema<
  typeof inboxSettleParametersSchema
>;

export const inboxSettleResultSchema = makeEffectRuntimeSchema(
  inboxSettleResultEffectSchema,
);
export type InboxSettleResult = InferRuntimeSchema<
  typeof inboxSettleResultSchema
>;

export const inboxSnoozeParametersSchema = makeEffectRuntimeSchema(
  inboxSnoozeParametersEffectSchema,
);
export type InboxSnoozeParameters = InferRuntimeSchema<
  typeof inboxSnoozeParametersSchema
>;

export const inboxSnoozeResultSchema = makeEffectRuntimeSchema(
  inboxSnoozeResultEffectSchema,
);
export type InboxSnoozeResult = InferRuntimeSchema<
  typeof inboxSnoozeResultSchema
>;

// Keep public declarations independent of the private Effect schema module.
export const INBOX_AGGREGATE_TYPE: "inbox_item" = aggregateType;
export const INBOX_SCHEMA_VERSION: "maia.inbox/v1" = schemaVersion;
export const MAX_INBOX_PAGE_SIZE: number = maximumPageSize;
export const MAX_INBOX_TITLE_LENGTH: number = maximumTitleLength;
export const MAX_INBOX_MARKDOWN_BYTES: number = maximumMarkdownBytes;
/** A Session's must-read items that wait unread at once (MUSTREAD-1). */
export const MAX_OPEN_MUST_READ_PER_SESSION = 16;
/** A Session that already has its limit of unread must-read items. */
export const INBOX_POST_LIMIT_ERROR_CODE = "inbox_post_limit" as const;
export const BOT_CONFIRMATION_TTL_MILLISECONDS: number = confirmationTtl;
