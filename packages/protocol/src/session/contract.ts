import type { InferRuntimeSchema } from "../runtime-schema/runtime-schema.js";
import { makeEffectRuntimeSchema } from "../runtime-schema/runtime-schema-effect.js";

import {
  agentPermissionConfirmParametersEffectSchema,
  agentPermissionConfirmResultEffectSchema,
  agentPermissionGrantEffectSchema,
  agentPermissionPreviewParametersEffectSchema,
  agentPermissionPreviewResultEffectSchema,
} from "./agent-permission-effect-schema.js";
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
  sessionResumeParametersEffectSchema,
  sessionResumeResultEffectSchema,
  sessionShowParametersEffectSchema,
  sessionShowResultEffectSchema,
  sessionSpawnParametersEffectSchema,
  sessionSpawnResultEffectSchema,
  sessionStartParametersEffectSchema,
  sessionStartResultEffectSchema,
  sessionStopParametersEffectSchema,
  sessionStopResultEffectSchema,
} from "./effect-schema.js";
import {
  sessionObservationEffectSchema,
  sessionObserveParametersEffectSchema,
  sessionObserveResultEffectSchema,
} from "./observation-effect-schema.js";

export const agentPermissionPreviewParametersSchema = makeEffectRuntimeSchema(
  agentPermissionPreviewParametersEffectSchema,
);
export const agentPermissionConfirmParametersSchema = makeEffectRuntimeSchema(
  agentPermissionConfirmParametersEffectSchema,
);
export const agentPermissionPreviewResultSchema = makeEffectRuntimeSchema(
  agentPermissionPreviewResultEffectSchema,
);
export const agentPermissionConfirmResultSchema = makeEffectRuntimeSchema(
  agentPermissionConfirmResultEffectSchema,
);
export const agentPermissionGrantSchema = makeEffectRuntimeSchema(
  agentPermissionGrantEffectSchema,
);
export type AgentPermissionPreviewParameters = InferRuntimeSchema<
  typeof agentPermissionPreviewParametersSchema
>;
export type AgentPermissionConfirmParameters = InferRuntimeSchema<
  typeof agentPermissionConfirmParametersSchema
>;
export type AgentPermissionPreviewResult = InferRuntimeSchema<
  typeof agentPermissionPreviewResultSchema
>;
export type AgentPermissionConfirmResult = InferRuntimeSchema<
  typeof agentPermissionConfirmResultSchema
>;
export type AgentPermissionGrant = InferRuntimeSchema<
  typeof agentPermissionGrantSchema
>;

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

export const sessionObserveParametersSchema = makeEffectRuntimeSchema(
  sessionObserveParametersEffectSchema,
);
export type SessionObserveParameters = InferRuntimeSchema<
  typeof sessionObserveParametersSchema
>;

export const sessionObservationSchema = makeEffectRuntimeSchema(
  sessionObservationEffectSchema,
);
export type SessionObservation = InferRuntimeSchema<
  typeof sessionObservationSchema
>;

export const sessionObserveResultSchema = makeEffectRuntimeSchema(
  sessionObserveResultEffectSchema,
);
export type SessionObserveResult = InferRuntimeSchema<
  typeof sessionObserveResultSchema
>;

export const sessionStopParametersSchema = makeEffectRuntimeSchema(
  sessionStopParametersEffectSchema,
);
export type SessionStopParameters = InferRuntimeSchema<
  typeof sessionStopParametersSchema
>;

export const sessionStopResultSchema = makeEffectRuntimeSchema(
  sessionStopResultEffectSchema,
);
export type SessionStopResult = InferRuntimeSchema<
  typeof sessionStopResultSchema
>;

export const sessionResumeParametersSchema = makeEffectRuntimeSchema(
  sessionResumeParametersEffectSchema,
);
export type SessionResumeParameters = InferRuntimeSchema<
  typeof sessionResumeParametersSchema
>;

export const sessionResumeResultSchema = makeEffectRuntimeSchema(
  sessionResumeResultEffectSchema,
);
export type SessionResumeResult = InferRuntimeSchema<
  typeof sessionResumeResultSchema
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
