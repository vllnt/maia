import type { InferRuntimeSchema } from "../runtime-schema/runtime-schema.js";
import { makeEffectRuntimeSchema } from "../runtime-schema/runtime-schema-effect.js";

import * as effectSchemas from "./effect-schema.js";

export const orchestrationTaskInputSchema = makeEffectRuntimeSchema(
  effectSchemas.orchestrationTaskInputEffectSchema,
);
export type OrchestrationTaskInput = InferRuntimeSchema<
  typeof orchestrationTaskInputSchema
>;
export const orchestrationTaskGraphSchema = makeEffectRuntimeSchema(
  effectSchemas.orchestrationTaskGraphEffectSchema,
);
export type OrchestrationTaskGraph = InferRuntimeSchema<
  typeof orchestrationTaskGraphSchema
>;

export const orchestrationTaskSchema = makeEffectRuntimeSchema(
  effectSchemas.orchestrationTaskEffectSchema,
);
export type OrchestrationTask = InferRuntimeSchema<
  typeof orchestrationTaskSchema
>;
export const orchestrationTaskSummarySchema = makeEffectRuntimeSchema(
  effectSchemas.orchestrationTaskSummaryEffectSchema,
);
export type OrchestrationTaskSummary = InferRuntimeSchema<
  typeof orchestrationTaskSummarySchema
>;
export const orchestrationRunSchema = makeEffectRuntimeSchema(
  effectSchemas.orchestrationRunEffectSchema,
);
export type OrchestrationRun = InferRuntimeSchema<
  typeof orchestrationRunSchema
>;
export const orchestrationAttemptSchema = makeEffectRuntimeSchema(
  effectSchemas.orchestrationAttemptEffectSchema,
);
export type OrchestrationAttempt = InferRuntimeSchema<
  typeof orchestrationAttemptSchema
>;
export const orchestrationDispatchSchema = makeEffectRuntimeSchema(
  effectSchemas.orchestrationDispatchEffectSchema,
);
export type OrchestrationDispatch = InferRuntimeSchema<
  typeof orchestrationDispatchSchema
>;
export const orchestrationMailboxSchema = makeEffectRuntimeSchema(
  effectSchemas.orchestrationMailboxEffectSchema,
);
export type OrchestrationMailbox = InferRuntimeSchema<
  typeof orchestrationMailboxSchema
>;
export const orchestrationMessageSchema = makeEffectRuntimeSchema(
  effectSchemas.orchestrationMessageEffectSchema,
);
export type OrchestrationMessage = InferRuntimeSchema<
  typeof orchestrationMessageSchema
>;
export const orchestrationDeliverySchema = makeEffectRuntimeSchema(
  effectSchemas.orchestrationDeliveryEffectSchema,
);
export type OrchestrationDelivery = InferRuntimeSchema<
  typeof orchestrationDeliverySchema
>;
export const orchestrationPendingDeliverySchema = makeEffectRuntimeSchema(
  effectSchemas.orchestrationPendingDeliveryEffectSchema,
);
export type OrchestrationPendingDelivery = InferRuntimeSchema<
  typeof orchestrationPendingDeliverySchema
>;
export const orchestrationAcknowledgedDeliverySchema = makeEffectRuntimeSchema(
  effectSchemas.orchestrationAcknowledgedDeliveryEffectSchema,
);
export type OrchestrationAcknowledgedDelivery = InferRuntimeSchema<
  typeof orchestrationAcknowledgedDeliverySchema
>;
export const orchestrationQuestionSchema = makeEffectRuntimeSchema(
  effectSchemas.orchestrationQuestionEffectSchema,
);
export type OrchestrationQuestion = InferRuntimeSchema<
  typeof orchestrationQuestionSchema
>;
export const orchestrationAggregateSchema = makeEffectRuntimeSchema(
  effectSchemas.orchestrationAggregateEffectSchema,
);
export type OrchestrationAggregate = InferRuntimeSchema<
  typeof orchestrationAggregateSchema
>;

const make = makeEffectRuntimeSchema;
export const orchestrationRunCreateParametersSchema = make(
  effectSchemas.orchestrationRunCreateParametersEffectSchema,
);
export type OrchestrationRunCreateParameters = InferRuntimeSchema<
  typeof orchestrationRunCreateParametersSchema
>;
export const orchestrationRunShowParametersSchema = make(
  effectSchemas.orchestrationRunShowParametersEffectSchema,
);
export type OrchestrationRunShowParameters = InferRuntimeSchema<
  typeof orchestrationRunShowParametersSchema
>;
export const orchestrationRunListParametersSchema = make(
  effectSchemas.orchestrationRunListParametersEffectSchema,
);
export type OrchestrationRunListParameters = InferRuntimeSchema<
  typeof orchestrationRunListParametersSchema
>;
export const orchestrationTaskListParametersSchema = make(
  effectSchemas.orchestrationTaskListParametersEffectSchema,
);
export type OrchestrationTaskListParameters = InferRuntimeSchema<
  typeof orchestrationTaskListParametersSchema
>;
export const orchestrationTaskShowParametersSchema = make(
  effectSchemas.orchestrationTaskShowParametersEffectSchema,
);
export type OrchestrationTaskShowParameters = InferRuntimeSchema<
  typeof orchestrationTaskShowParametersSchema
>;
export const orchestrationDispatchShowParametersSchema = make(
  effectSchemas.orchestrationDispatchShowParametersEffectSchema,
);
export type OrchestrationDispatchShowParameters = InferRuntimeSchema<
  typeof orchestrationDispatchShowParametersSchema
>;
export const orchestrationInboxCheckParametersSchema = make(
  effectSchemas.orchestrationInboxCheckParametersEffectSchema,
);
export type OrchestrationInboxCheckParameters = InferRuntimeSchema<
  typeof orchestrationInboxCheckParametersSchema
>;
export const orchestrationInboxAckParametersSchema = make(
  effectSchemas.orchestrationInboxAckParametersEffectSchema,
);
export type OrchestrationInboxAckParameters = InferRuntimeSchema<
  typeof orchestrationInboxAckParametersSchema
>;
export const orchestrationQuestionOpenParametersSchema = make(
  effectSchemas.orchestrationQuestionOpenParametersEffectSchema,
);
export type OrchestrationQuestionOpenParameters = InferRuntimeSchema<
  typeof orchestrationQuestionOpenParametersSchema
>;
export const orchestrationQuestionReplyParametersSchema = make(
  effectSchemas.orchestrationQuestionReplyParametersEffectSchema,
);
export type OrchestrationQuestionReplyParameters = InferRuntimeSchema<
  typeof orchestrationQuestionReplyParametersSchema
>;
export const orchestrationQuestionCancelParametersSchema = make(
  effectSchemas.orchestrationQuestionCancelParametersEffectSchema,
);
export type OrchestrationQuestionCancelParameters = InferRuntimeSchema<
  typeof orchestrationQuestionCancelParametersSchema
>;
export const orchestrationDispatchSettleTerminalParametersSchema = make(
  effectSchemas.orchestrationDispatchSettleTerminalParametersEffectSchema,
);
export type OrchestrationDispatchSettleTerminalParameters = InferRuntimeSchema<
  typeof orchestrationDispatchSettleTerminalParametersSchema
>;

export const orchestrationRunCreateResultSchema = make(
  effectSchemas.orchestrationRunCreateResultEffectSchema,
);
export type OrchestrationRunCreateResult = InferRuntimeSchema<
  typeof orchestrationRunCreateResultSchema
>;
export const orchestrationRunShowResultSchema = make(
  effectSchemas.orchestrationRunShowResultEffectSchema,
);
export type OrchestrationRunShowResult = InferRuntimeSchema<
  typeof orchestrationRunShowResultSchema
>;
export const orchestrationRunListResultSchema = make(
  effectSchemas.orchestrationRunListResultEffectSchema,
);
export type OrchestrationRunListResult = InferRuntimeSchema<
  typeof orchestrationRunListResultSchema
>;
export const orchestrationTaskListResultSchema = make(
  effectSchemas.orchestrationTaskListResultEffectSchema,
);
export type OrchestrationTaskListResult = InferRuntimeSchema<
  typeof orchestrationTaskListResultSchema
>;
export const orchestrationTaskShowResultSchema = make(
  effectSchemas.orchestrationTaskShowResultEffectSchema,
);
export type OrchestrationTaskShowResult = InferRuntimeSchema<
  typeof orchestrationTaskShowResultSchema
>;
export const orchestrationDispatchShowResultSchema = make(
  effectSchemas.orchestrationDispatchShowResultEffectSchema,
);
export type OrchestrationDispatchShowResult = InferRuntimeSchema<
  typeof orchestrationDispatchShowResultSchema
>;
export const orchestrationInboxCheckResultSchema = make(
  effectSchemas.orchestrationInboxCheckResultEffectSchema,
);
export type OrchestrationInboxCheckResult = InferRuntimeSchema<
  typeof orchestrationInboxCheckResultSchema
>;
export const orchestrationInboxAckResultSchema = make(
  effectSchemas.orchestrationInboxAckResultEffectSchema,
);
export type OrchestrationInboxAckResult = InferRuntimeSchema<
  typeof orchestrationInboxAckResultSchema
>;
export const orchestrationQuestionOpenResultSchema = make(
  effectSchemas.orchestrationQuestionOpenResultEffectSchema,
);
export type OrchestrationQuestionOpenResult = InferRuntimeSchema<
  typeof orchestrationQuestionOpenResultSchema
>;
export const orchestrationQuestionReplyResultSchema = make(
  effectSchemas.orchestrationQuestionReplyResultEffectSchema,
);
export type OrchestrationQuestionReplyResult = InferRuntimeSchema<
  typeof orchestrationQuestionReplyResultSchema
>;
export const orchestrationQuestionCancelResultSchema = make(
  effectSchemas.orchestrationQuestionCancelResultEffectSchema,
);
export type OrchestrationQuestionCancelResult = InferRuntimeSchema<
  typeof orchestrationQuestionCancelResultSchema
>;
export const orchestrationDispatchSettleTerminalResultSchema = make(
  effectSchemas.orchestrationDispatchSettleTerminalResultEffectSchema,
);
export type OrchestrationDispatchSettleTerminalResult = InferRuntimeSchema<
  typeof orchestrationDispatchSettleTerminalResultSchema
>;

export type OrchestrationResult =
  | OrchestrationDispatchSettleTerminalResult
  | OrchestrationDispatchShowResult
  | OrchestrationInboxAckResult
  | OrchestrationInboxCheckResult
  | OrchestrationQuestionCancelResult
  | OrchestrationQuestionOpenResult
  | OrchestrationQuestionReplyResult
  | OrchestrationRunCreateResult
  | OrchestrationRunListResult
  | OrchestrationRunShowResult
  | OrchestrationTaskListResult
  | OrchestrationTaskShowResult;

export * from "./canonical.js";
export * from "./policy.js";
export * from "./version.js";
