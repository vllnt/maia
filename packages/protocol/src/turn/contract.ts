import type { CommandReceipt } from "../command-receipt/index.js";
import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type {
  InferRuntimeSchema,
  RuntimeSchema,
} from "../runtime-schema/index.js";

import {
  turnAttachmentEffectSchema,
  turnAttachmentPolicyParametersEffectSchema,
  turnAttachmentPolicyResultEffectSchema,
  turnAttachmentReadParametersEffectSchema,
  turnAttachmentReadResultEffectSchema,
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

export const turnAttachmentReadParametersSchema = makeEffectRuntimeSchema(
  turnAttachmentReadParametersEffectSchema,
);
export type TurnAttachmentReadParameters = InferRuntimeSchema<
  typeof turnAttachmentReadParametersSchema
>;

export const turnAttachmentReadResultSchema = makeEffectRuntimeSchema(
  turnAttachmentReadResultEffectSchema,
);
export type TurnAttachmentReadResult = InferRuntimeSchema<
  typeof turnAttachmentReadResultSchema
>;

export const turnCancelParametersSchema = makeEffectRuntimeSchema(
  turnCancelParametersEffectSchema,
);
export type TurnCancelParameters = InferRuntimeSchema<
  typeof turnCancelParametersSchema
>;

/*
 * Each result that carries a turn names `Turn` and `CommandReceipt` rather
 * than letting the compiler spell both out in its declaration, which keeps
 * the public declarations within their byte budget
 * (scripts/quality/verify-protocol-public-declarations.mjs). Each schema's
 * annotation checks that the schema decodes into its name, and the contract
 * test checks that the name is no wider than the schema.
 */
type TurnDelivery = "duplicate" | "new";
type TurnSteerPath = TurnSteerPreviewResult["path"];

export type TurnCancelResult = {
  readonly delivery: TurnDelivery;
  readonly method: "turn.cancel";
  readonly outcome: "already_dispatched" | "cancelled";
  readonly receipt: CommandReceipt;
  readonly turn: Turn;
};
export const turnCancelResultSchema: RuntimeSchema<TurnCancelResult> =
  makeEffectRuntimeSchema(turnCancelResultEffectSchema);

export const turnQueueEditParametersSchema = makeEffectRuntimeSchema(
  turnQueueEditParametersEffectSchema,
);
export type TurnQueueEditParameters = InferRuntimeSchema<
  typeof turnQueueEditParametersSchema
>;

export type TurnQueueEditResult = {
  readonly delivery: TurnDelivery;
  readonly method: "turn.queue.edit";
  readonly receipt: CommandReceipt;
  readonly turn: Turn;
};
export const turnQueueEditResultSchema: RuntimeSchema<TurnQueueEditResult> =
  makeEffectRuntimeSchema(turnQueueEditResultEffectSchema);

export const turnQueuePromoteParametersSchema = makeEffectRuntimeSchema(
  turnQueuePromoteParametersEffectSchema,
);
export type TurnQueuePromoteParameters = InferRuntimeSchema<
  typeof turnQueuePromoteParametersSchema
>;

export type TurnQueuePromoteResult = {
  readonly delivery: TurnDelivery;
  readonly method: "turn.queue.promote";
  readonly outcome: "already_dispatched" | "promoted";
  readonly path?: Extract<TurnSteerPath, "interrupt-restart">;
  readonly receipt: CommandReceipt;
  readonly sourceTurnId?: string;
  readonly turn: Turn;
};
export const turnQueuePromoteResultSchema: RuntimeSchema<TurnQueuePromoteResult> =
  makeEffectRuntimeSchema(turnQueuePromoteResultEffectSchema);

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

export type TurnInterruptResult = {
  readonly delivery: TurnDelivery;
  readonly method: "turn.interrupt";
  readonly receipt: CommandReceipt;
  readonly turn: Turn;
};
export const turnInterruptResultSchema: RuntimeSchema<TurnInterruptResult> =
  makeEffectRuntimeSchema(turnInterruptResultEffectSchema);

export type TurnSendResult = {
  readonly delivery: TurnDelivery;
  readonly method: "turn.send";
  readonly path?: TurnSteerPath;
  readonly receipt: CommandReceipt;
  readonly sourceTurnId?: string;
  readonly turn: Turn;
};
export const turnSendResultSchema: RuntimeSchema<TurnSendResult> =
  makeEffectRuntimeSchema(turnSendResultEffectSchema);

export type TurnShowResult = {
  readonly method: "turn.show";
  readonly turn: Turn;
};
export const turnShowResultSchema: RuntimeSchema<TurnShowResult> =
  makeEffectRuntimeSchema(turnShowResultEffectSchema);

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

export type TurnSteerConfirmResult = {
  readonly delivery: TurnDelivery;
  readonly method: "turn.steer.confirm";
  readonly path: TurnSteerPath;
  readonly receipt: CommandReceipt;
  readonly source: Turn;
  readonly turn: Turn;
};
export const turnSteerConfirmResultSchema: RuntimeSchema<TurnSteerConfirmResult> =
  makeEffectRuntimeSchema(turnSteerConfirmResultEffectSchema);

export type TurnResult =
  | TurnAttachmentPolicyResult
  | TurnAttachmentReadResult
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
