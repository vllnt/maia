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
  MAX_APPROVAL_OPTION_LABEL_BYTES as maximumOptionLabelBytes,
  MAX_APPROVAL_PAGE_SIZE as maximumPageSize,
  MAX_APPROVAL_QUESTION_BYTES as maximumQuestionBytes,
  MAX_APPROVAL_QUESTIONS as maximumQuestions,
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
/** One question of a request that asks up to four at once. */
export type ApprovalQuestion = NonNullable<Approval["questions"]>[number];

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
export const MAX_APPROVAL_QUESTIONS: number = maximumQuestions;
export const MAX_APPROVAL_QUESTION_BYTES: number = maximumQuestionBytes;
export const MAX_APPROVAL_OPTION_LABEL_BYTES: number = maximumOptionLabelBytes;

const answerBytes = new TextEncoder();

const graphemes = new Intl.Segmenter();

/** The longest leading part of `text` that fits in `limit` UTF-8 bytes, cut between characters. */
const fitBytes = (text: string, limit: number): string =>
  [...graphemes.segment(text)].reduce(
    (kept, { segment }) => {
      const bytes = kept.bytes + answerBytes.encode(segment).byteLength;
      return kept.full || bytes > limit
        ? { ...kept, full: true }
        : { bytes, full: false, text: kept.text + segment };
    },
    { bytes: 0, full: false, text: "" },
  ).text;

/**
 * The one answer text a reply to more than one question reads as: each question,
 * then the answers a person gave it, cut to the answer budget. Every client
 * sends it with `answers`, so a reader of `answer` alone sees the same reply.
 */
export const answerTextOf = (
  questions: readonly Pick<ApprovalQuestion, "question">[],
  answers: readonly (readonly string[])[],
): string =>
  fitBytes(
    questions
      .map(
        (question, index) =>
          `${question.question}\n${(answers[index] ?? []).join(", ")}`,
      )
      .join("\n\n"),
    maximumAnswerBytes,
  );
