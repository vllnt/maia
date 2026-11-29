import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import {
  turnAttachmentEffectSchema,
  turnAttachmentPolicyParametersEffectSchema,
  turnAttachmentPolicyResultEffectSchema,
  turnAttachmentUploadEffectSchema,
  turnCancelParametersEffectSchema,
  turnCancelResultEffectSchema,
  turnEffectSchema,
  turnInputEffectSchema,
  turnInterruptParametersEffectSchema,
  turnInterruptResultEffectSchema,
  turnQueueEditParametersEffectSchema,
  turnQueueEditResultEffectSchema,
  turnQueueListParametersEffectSchema,
  turnQueueListResultEffectSchema,
  turnQueuePromoteParametersEffectSchema,
  turnQueuePromoteResultEffectSchema,
  turnSendParametersEffectSchema,
  turnSendResultEffectSchema,
  turnShowParametersEffectSchema,
  turnShowResultEffectSchema,
  turnSteerConfirmParametersEffectSchema,
  turnSteerConfirmResultEffectSchema,
  turnSteerPreviewParametersEffectSchema,
  turnSteerPreviewResultEffectSchema,
  turnTokenUsageEffectSchema,
} from "./effect-schema.js";
import type { TurnWaitResult } from "./wait-contract.js";

/**
 * Typed refusals a client branches on. `turn_attachment_refused`: attachments
 * break the Node's size cap or type allow-list. `turn_not_queued`: the turn
 * is no longer in the queue, so the request changed nothing. An edit gets it
 * for any turn that left the queue; a cancel or a promote gets it for a turn
 * that ended failed, and reports one that dispatched first as the
 * `already_dispatched` outcome instead. `turn_queue_full`: the Session holds
 * its limit of pending turns.
 */
export const TURN_ERROR_CODES = [
  "turn_attachment_refused",
  "turn_not_queued",
  "turn_queue_full",
] as const;
export type TurnErrorCode = (typeof TURN_ERROR_CODES)[number];

export const turnAttachmentSchema = makeEffectRuntimeSchema(
  turnAttachmentEffectSchema,
);
export type TurnAttachment = InferRuntimeSchema<typeof turnAttachmentSchema>;

export const turnAttachmentUploadSchema = makeEffectRuntimeSchema(
  turnAttachmentUploadEffectSchema,
);
export type TurnAttachmentUpload = InferRuntimeSchema<
  typeof turnAttachmentUploadSchema
>;

export const turnAttachmentPolicyParametersSchema = makeEffectRuntimeSchema(
  turnAttachmentPolicyParametersEffectSchema,
);
export type TurnAttachmentPolicyParameters = InferRuntimeSchema<
  typeof turnAttachmentPolicyParametersSchema
>;

export const turnAttachmentPolicyResultSchema = makeEffectRuntimeSchema(
  turnAttachmentPolicyResultEffectSchema,
);
export type TurnAttachmentPolicyResult = InferRuntimeSchema<
  typeof turnAttachmentPolicyResultSchema
>;

export const turnCancelParametersSchema = makeEffectRuntimeSchema(
  turnCancelParametersEffectSchema,
);
export type TurnCancelParameters = InferRuntimeSchema<
  typeof turnCancelParametersSchema
>;

export const turnCancelResultSchema = makeEffectRuntimeSchema(
  turnCancelResultEffectSchema,
);
export type TurnCancelResult = InferRuntimeSchema<
  typeof turnCancelResultSchema
>;

export const turnQueueEditParametersSchema = makeEffectRuntimeSchema(
  turnQueueEditParametersEffectSchema,
);
export type TurnQueueEditParameters = InferRuntimeSchema<
  typeof turnQueueEditParametersSchema
>;

export const turnQueueEditResultSchema = makeEffectRuntimeSchema(
  turnQueueEditResultEffectSchema,
);
export type TurnQueueEditResult = InferRuntimeSchema<
  typeof turnQueueEditResultSchema
>;

export const turnQueuePromoteParametersSchema = makeEffectRuntimeSchema(
  turnQueuePromoteParametersEffectSchema,
);
export type TurnQueuePromoteParameters = InferRuntimeSchema<
  typeof turnQueuePromoteParametersSchema
>;

export const turnQueuePromoteResultSchema = makeEffectRuntimeSchema(
  turnQueuePromoteResultEffectSchema,
);
export type TurnQueuePromoteResult = InferRuntimeSchema<
  typeof turnQueuePromoteResultSchema
>;

export const turnQueueListParametersSchema = makeEffectRuntimeSchema(
  turnQueueListParametersEffectSchema,
);
export type TurnQueueListParameters = InferRuntimeSchema<
  typeof turnQueueListParametersSchema
>;

export const turnQueueListResultSchema = makeEffectRuntimeSchema(
  turnQueueListResultEffectSchema,
);
export type TurnQueueListResult = InferRuntimeSchema<
  typeof turnQueueListResultSchema
>;

export const turnSchema = makeEffectRuntimeSchema(turnEffectSchema);
export type Turn = InferRuntimeSchema<typeof turnSchema>;

export const turnInputSchema = makeEffectRuntimeSchema(turnInputEffectSchema);
export type TurnInput = InferRuntimeSchema<typeof turnInputSchema>;

export const turnTokenUsageSchema = makeEffectRuntimeSchema(
  turnTokenUsageEffectSchema,
);
export type TurnTokenUsage = InferRuntimeSchema<typeof turnTokenUsageSchema>;

export const turnInterruptParametersSchema = makeEffectRuntimeSchema(
  turnInterruptParametersEffectSchema,
);
export type TurnInterruptParameters = InferRuntimeSchema<
  typeof turnInterruptParametersSchema
>;

export const turnSendParametersSchema = makeEffectRuntimeSchema(
  turnSendParametersEffectSchema,
);
export type TurnSendParameters = InferRuntimeSchema<
  typeof turnSendParametersSchema
>;

export const turnShowParametersSchema = makeEffectRuntimeSchema(
  turnShowParametersEffectSchema,
);
export type TurnShowParameters = InferRuntimeSchema<
  typeof turnShowParametersSchema
>;

export const turnInterruptResultSchema = makeEffectRuntimeSchema(
  turnInterruptResultEffectSchema,
);
export type TurnInterruptResult = InferRuntimeSchema<
  typeof turnInterruptResultSchema
>;

export const turnSendResultSchema = makeEffectRuntimeSchema(
  turnSendResultEffectSchema,
);
export type TurnSendResult = InferRuntimeSchema<typeof turnSendResultSchema>;

export const turnShowResultSchema = makeEffectRuntimeSchema(
  turnShowResultEffectSchema,
);
export type TurnShowResult = InferRuntimeSchema<typeof turnShowResultSchema>;

export const turnSteerPreviewParametersSchema = makeEffectRuntimeSchema(
  turnSteerPreviewParametersEffectSchema,
);
export type TurnSteerPreviewParameters = InferRuntimeSchema<
  typeof turnSteerPreviewParametersSchema
>;

export const turnSteerPreviewResultSchema = makeEffectRuntimeSchema(
  turnSteerPreviewResultEffectSchema,
);
export type TurnSteerPreviewResult = InferRuntimeSchema<
  typeof turnSteerPreviewResultSchema
>;

export const turnSteerConfirmParametersSchema = makeEffectRuntimeSchema(
  turnSteerConfirmParametersEffectSchema,
);
export type TurnSteerConfirmParameters = InferRuntimeSchema<
  typeof turnSteerConfirmParametersSchema
>;

export const turnSteerConfirmResultSchema = makeEffectRuntimeSchema(
  turnSteerConfirmResultEffectSchema,
);
export type TurnSteerConfirmResult = InferRuntimeSchema<
  typeof turnSteerConfirmResultSchema
>;

export type TurnResult =
  | TurnAttachmentPolicyResult
  | TurnCancelResult
  | TurnInterruptResult
  | TurnQueueEditResult
  | TurnQueueListResult
  | TurnQueuePromoteResult
  | TurnSendResult
  | TurnShowResult
  | TurnSteerConfirmResult
  | TurnSteerPreviewResult
  | TurnWaitResult;
