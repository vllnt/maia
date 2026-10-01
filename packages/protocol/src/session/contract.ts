import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import {
  sessionCreateParametersEffectSchema,
  sessionCreateResultEffectSchema,
  sessionDeliveryEffectSchema,
  sessionEffectSchema,
  sessionEventEffectSchema,
  sessionEventsListParametersEffectSchema,
  sessionEventsListResultEffectSchema,
  sessionInboxAckParametersEffectSchema,
  sessionInboxAckResultEffectSchema,
  sessionInboxCheckParametersEffectSchema,
  sessionInboxCheckResultEffectSchema,
  sessionListParametersEffectSchema,
  sessionListResultEffectSchema,
  sessionMailboxEffectSchema,
  sessionMessageEffectSchema,
  sessionMessageSendParametersEffectSchema,
  sessionMessageSendResultEffectSchema,
  sessionShowParametersEffectSchema,
  sessionShowResultEffectSchema,
  sessionSpawnParametersEffectSchema,
  sessionSpawnResultEffectSchema,
  sessionStartParametersEffectSchema,
  sessionStartResultEffectSchema,
} from "./effect-schema.js";
import type { SessionObserveResult } from "./observation-contract.js";
import type {
  SessionResumeResult,
  SessionStopResult,
} from "./stop-resume-contract.js";

export const sessionSchema = makeEffectRuntimeSchema(sessionEffectSchema);
export type Session = InferRuntimeSchema<typeof sessionSchema>;

export const sessionEventSchema = makeEffectRuntimeSchema(
  sessionEventEffectSchema,
);
export type SessionEvent = InferRuntimeSchema<typeof sessionEventSchema>;

export const sessionCreateParametersSchema = makeEffectRuntimeSchema(
  sessionCreateParametersEffectSchema,
);
export type SessionCreateParameters = InferRuntimeSchema<
  typeof sessionCreateParametersSchema
>;

export const sessionMailboxSchema = makeEffectRuntimeSchema(
  sessionMailboxEffectSchema,
);
export type SessionMailbox = InferRuntimeSchema<typeof sessionMailboxSchema>;

export const sessionMessageSchema = makeEffectRuntimeSchema(
  sessionMessageEffectSchema,
);
export type SessionMessage = InferRuntimeSchema<typeof sessionMessageSchema>;

export const sessionDeliverySchema = makeEffectRuntimeSchema(
  sessionDeliveryEffectSchema,
);
export type SessionDelivery = InferRuntimeSchema<typeof sessionDeliverySchema>;

export const sessionMessageSendParametersSchema = makeEffectRuntimeSchema(
  sessionMessageSendParametersEffectSchema,
);
export type SessionMessageSendParameters = InferRuntimeSchema<
  typeof sessionMessageSendParametersSchema
>;

export const sessionInboxCheckParametersSchema = makeEffectRuntimeSchema(
  sessionInboxCheckParametersEffectSchema,
);
export type SessionInboxCheckParameters = InferRuntimeSchema<
  typeof sessionInboxCheckParametersSchema
>;

export const sessionInboxAckParametersSchema = makeEffectRuntimeSchema(
  sessionInboxAckParametersEffectSchema,
);
export type SessionInboxAckParameters = InferRuntimeSchema<
  typeof sessionInboxAckParametersSchema
>;

export const sessionListParametersSchema = makeEffectRuntimeSchema(
  sessionListParametersEffectSchema,
);
export type SessionListParameters = InferRuntimeSchema<
  typeof sessionListParametersSchema
>;

export const sessionShowParametersSchema = makeEffectRuntimeSchema(
  sessionShowParametersEffectSchema,
);
export type SessionShowParameters = InferRuntimeSchema<
  typeof sessionShowParametersSchema
>;

export const sessionSpawnParametersSchema = makeEffectRuntimeSchema(
  sessionSpawnParametersEffectSchema,
);
export type SessionSpawnParameters = InferRuntimeSchema<
  typeof sessionSpawnParametersSchema
>;

export const sessionSpawnResultSchema = makeEffectRuntimeSchema(
  sessionSpawnResultEffectSchema,
);
export type SessionSpawnResult = InferRuntimeSchema<
  typeof sessionSpawnResultSchema
>;

export const sessionEventsListParametersSchema = makeEffectRuntimeSchema(
  sessionEventsListParametersEffectSchema,
);
export type SessionEventsListParameters = InferRuntimeSchema<
  typeof sessionEventsListParametersSchema
>;

export const sessionCreateResultSchema = makeEffectRuntimeSchema(
  sessionCreateResultEffectSchema,
);
export type SessionCreateResult = InferRuntimeSchema<
  typeof sessionCreateResultSchema
>;

export const sessionMessageSendResultSchema = makeEffectRuntimeSchema(
  sessionMessageSendResultEffectSchema,
);
export type SessionMessageSendResult = InferRuntimeSchema<
  typeof sessionMessageSendResultSchema
>;

export const sessionInboxCheckResultSchema = makeEffectRuntimeSchema(
  sessionInboxCheckResultEffectSchema,
);
export type SessionInboxCheckResult = InferRuntimeSchema<
  typeof sessionInboxCheckResultSchema
>;

export const sessionInboxAckResultSchema = makeEffectRuntimeSchema(
  sessionInboxAckResultEffectSchema,
);
export type SessionInboxAckResult = InferRuntimeSchema<
  typeof sessionInboxAckResultSchema
>;

export const sessionListResultSchema = makeEffectRuntimeSchema(
  sessionListResultEffectSchema,
);
export type SessionListResult = InferRuntimeSchema<
  typeof sessionListResultSchema
>;

export const sessionShowResultSchema = makeEffectRuntimeSchema(
  sessionShowResultEffectSchema,
);
export type SessionShowResult = InferRuntimeSchema<
  typeof sessionShowResultSchema
>;

export const sessionEventsListResultSchema = makeEffectRuntimeSchema(
  sessionEventsListResultEffectSchema,
);
export type SessionEventsListResult = InferRuntimeSchema<
  typeof sessionEventsListResultSchema
>;

export const sessionStartParametersSchema = makeEffectRuntimeSchema(
  sessionStartParametersEffectSchema,
);
export type SessionStartParameters = InferRuntimeSchema<
  typeof sessionStartParametersSchema
>;

export const sessionStartResultSchema = makeEffectRuntimeSchema(
  sessionStartResultEffectSchema,
);
export type SessionStartResult = InferRuntimeSchema<
  typeof sessionStartResultSchema
>;

export type SessionResult =
  | SessionCreateResult
  | SessionEventsListResult
  | SessionInboxAckResult
  | SessionInboxCheckResult
  | SessionListResult
  | SessionMessageSendResult
  | SessionObserveResult
  | SessionResumeResult
  | SessionShowResult
  | SessionSpawnResult
  | SessionStartResult
  | SessionStopResult;

export {
  DEFAULT_SESSION_INBOX_CHECK_LIMIT,
  DEFAULT_SESSION_STALL_AFTER_SECONDS,
  MAX_SESSION_INBOX_CHECK_LIMIT,
  MAX_SESSION_INBOX_CHECK_RESULT_BYTES,
  MAX_SESSION_MAILBOX_CONTENT_BYTES,
  MAX_SESSION_MAILBOX_DELIVERIES,
  MAX_SESSION_MESSAGE_BODY_BYTES,
  MAX_SESSION_MESSAGE_SUBJECT_BYTES,
  MAX_SESSION_OBSERVE_IDS,
  MAX_SESSION_STALL_AFTER_SECONDS,
  MIN_SESSION_STALL_AFTER_SECONDS,
} from "./policy.js";
export {
  LEGACY_SESSION_SCHEMA_VERSION,
  SESSION_EVENT_SCHEMA_VERSION,
  SESSION_SCHEMA_VERSION,
} from "./version.js";
