import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import {
  APPROVAL_SCHEMA_VERSION as schemaVersion,
  APPROVAL_TTL_MILLISECONDS as ttlMilliseconds,
  approvalEffectSchema,
  approvalListParametersEffectSchema,
  approvalPromptEffectSchema,
  approvalRespondParametersEffectSchema,
  approvalShowParametersEffectSchema,
  MAX_APPROVAL_ANSWER_BYTES as maximumAnswerBytes,
  MAX_APPROVAL_PAGE_SIZE as maximumPageSize,
  MAX_APPROVAL_REASON_BYTES as maximumReasonBytes,
  MAX_APPROVAL_SUMMARY_BYTES as maximumSummaryBytes,
} from "./request-effect-schema.js";
import {
  APPROVAL_AGGREGATE_TYPE as aggregateType,
  approvalListResultEffectSchema,
  approvalRespondResultEffectSchema,
  approvalShowResultEffectSchema,
} from "./result-effect-schema.js";

/** Typed failures every approval client can branch on. */
export const APPROVAL_ERROR_CODES = [
  "approval_closed",
  "approval_expired",
  /** A Session already has its limit of requests waiting for a person. */
  "approval_pending_limit",
  "approval_request_changed",
] as const;
export type ApprovalErrorCode = (typeof APPROVAL_ERROR_CODES)[number];

export const approvalSchema = makeEffectRuntimeSchema(approvalEffectSchema);
export type Approval = InferRuntimeSchema<typeof approvalSchema>;

export const approvalPromptSchema = makeEffectRuntimeSchema(
  approvalPromptEffectSchema,
);
export type ApprovalPrompt = InferRuntimeSchema<typeof approvalPromptSchema>;

export const approvalListParametersSchema = makeEffectRuntimeSchema(
  approvalListParametersEffectSchema,
);
export type ApprovalListParameters = InferRuntimeSchema<
  typeof approvalListParametersSchema
>;
export const approvalShowParametersSchema = makeEffectRuntimeSchema(
  approvalShowParametersEffectSchema,
);
export type ApprovalShowParameters = InferRuntimeSchema<
  typeof approvalShowParametersSchema
>;
export const approvalRespondParametersSchema = makeEffectRuntimeSchema(
  approvalRespondParametersEffectSchema,
);
export type ApprovalRespondParameters = InferRuntimeSchema<
  typeof approvalRespondParametersSchema
>;

export const approvalListResultSchema = makeEffectRuntimeSchema(
  approvalListResultEffectSchema,
);
export type ApprovalListResult = InferRuntimeSchema<
  typeof approvalListResultSchema
>;
export const approvalShowResultSchema = makeEffectRuntimeSchema(
  approvalShowResultEffectSchema,
);
export type ApprovalShowResult = InferRuntimeSchema<
  typeof approvalShowResultSchema
>;
export const approvalRespondResultSchema = makeEffectRuntimeSchema(
  approvalRespondResultEffectSchema,
);
export type ApprovalRespondResult = InferRuntimeSchema<
  typeof approvalRespondResultSchema
>;

// Keep public declarations independent of the private Effect schema module.
export const APPROVAL_SCHEMA_VERSION: "maia.approval/v1" = schemaVersion;
export const APPROVAL_AGGREGATE_TYPE: "approval" = aggregateType;
export const APPROVAL_TTL_MILLISECONDS: number = ttlMilliseconds;
export const MAX_APPROVAL_PAGE_SIZE: number = maximumPageSize;
export const MAX_APPROVAL_SUMMARY_BYTES: number = maximumSummaryBytes;
export const MAX_APPROVAL_REASON_BYTES: number = maximumReasonBytes;
export const MAX_APPROVAL_ANSWER_BYTES: number = maximumAnswerBytes;
