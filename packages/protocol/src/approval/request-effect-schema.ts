import * as Schema from "effect/Schema";

import {
  aggregateRevisionEffectSchema,
  protocolIdentifierEffectSchema as id,
  recordedAtEffectSchema,
} from "../envelope/effect-schema.js";
import { APPROVAL_EXECUTOR_IDS } from "../executor/index.js";

export const APPROVAL_SCHEMA_VERSION = "maia.approval/v1";
/** How long a worker waits for a person before the Node denies the request. */
export const APPROVAL_TTL_MILLISECONDS = 10 * 60 * 1000;
export const MAX_APPROVAL_PAGE_SIZE = 50;
/** The exact command, patch summary, tool call or question a person reads. */
export const MAX_APPROVAL_SUMMARY_BYTES = 8192;
export const MAX_APPROVAL_REASON_BYTES = 1024;
export const MAX_APPROVAL_ANSWER_BYTES = 4096;
/** The most questions one request asks at once, as Claude Code's AskUserQuestion does. */
export const MAX_APPROVAL_QUESTIONS = 4;
/** The longest option description a question shows, and each answer a person gives it. */
export const MAX_APPROVAL_QUESTION_BYTES = 1024;
/** The longest option label a request shows. */
export const MAX_APPROVAL_OPTION_LABEL_BYTES = 240;

const utf8 = new TextEncoder();
const TAB = 9;
const LINE_FEED = 10;
const CARRIAGE_RETURN = 13;
const LAST_C0_CONTROL = 31;
const DELETE = 127;
const LAST_C1_CONTROL = 159;
/** LF, CRLF and tabs are formatting; any other control could drive a terminal. */
const hasTerminalControl = (value: string): boolean =>
  Array.from({ length: value.length }, (_, index) => index).some((index) => {
    const code = value.codePointAt(index) ?? 0;
    if (code === CARRIAGE_RETURN)
      return value.codePointAt(index + 1) !== LINE_FEED;
    if (code === TAB || code === LINE_FEED) return false;
    return (
      code <= LAST_C0_CONTROL || (code >= DELETE && code <= LAST_C1_CONTROL)
    );
  });
/**
 * Invisible format characters (bidi overrides, zero-width marks) and line or
 * paragraph separators could make the text a person reads differ from what
 * runs.
 */
const hiddenFormatting = /[\p{Cf}\u2028\u2029]/u;
const text = (maximumBytes: number) =>
  Schema.String.check(
    Schema.isMinLength(1),
    Schema.makeFilter(
      (value) =>
        utf8.encode(value).byteLength <= maximumBytes &&
        !hasTerminalControl(value) &&
        !hiddenFormatting.test(value),
      { expected: `text of at most ${String(maximumBytes)} UTF-8 bytes` },
    ),
  );

export const approvalDigestEffectSchema = Schema.String.check(
  Schema.isPattern(/^sha256:[a-f0-9]{64}$/u),
);
export const approvalKindEffectSchema = Schema.Literals([
  "command",
  "file_change",
  "question",
  "tool",
]);
export const approvalStatusEffectSchema = Schema.Literals([
  "approved",
  "answered",
  "cancelled",
  "denied",
  "expired",
  "pending",
]);
export const approvalDecisionEffectSchema = Schema.Literals([
  "answer",
  "approve",
  "approve_for_session",
  "deny",
]);
export const approvalOptionEffectSchema = Schema.Struct({
  label: text(MAX_APPROVAL_OPTION_LABEL_BYTES),
  optionId: Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9_-]{0,31}$/u)),
});
const optionsEffectSchema = Schema.optional(
  Schema.Array(approvalOptionEffectSchema).check(Schema.isBetweenLength(2, 8)),
);

/** One answer a question offers, with the worker's own description of it. */
export const approvalQuestionOptionEffectSchema = Schema.Struct({
  description: Schema.optional(text(MAX_APPROVAL_QUESTION_BYTES)),
  label: text(MAX_APPROVAL_OPTION_LABEL_BYTES),
  optionId: approvalOptionEffectSchema.fields.optionId,
  /** The answer the worker recommends: a question's first option, and no other. */
  recommended: Schema.optional(Schema.Literal(true)),
});

/**
 * One question of a request that asks up to four at once: a short header, the
 * question, its options and whether a person may pick more than one. A
 * person may always answer in their own words instead. A header and question
 * share the summary's budget, as a single question always did: the summary
 * holds every one of them.
 */
export const approvalQuestionEffectSchema = Schema.Struct({
  header: Schema.optional(text(MAX_APPROVAL_SUMMARY_BYTES)),
  multiSelect: Schema.optional(Schema.Literal(true)),
  options: Schema.optional(
    Schema.Array(approvalQuestionOptionEffectSchema).check(
      Schema.isBetweenLength(2, 8),
      Schema.makeFilter(
        (options) =>
          options.every(
            (option, index) => option.recommended === undefined || index === 0,
          ),
        { expected: "the recommended option first, and no other" },
      ),
    ),
  ),
  question: text(MAX_APPROVAL_SUMMARY_BYTES),
});

const questionsEffectSchema = Schema.optional(
  Schema.Array(approvalQuestionEffectSchema).check(
    Schema.isBetweenLength(1, MAX_APPROVAL_QUESTIONS),
  ),
);

/**
 * A person's answer to each question of a request that asks up to four, in
 * order: the labels they picked, or their own words. An answer to a
 * single-select question holds one entry.
 */
export const approvalAnswersEffectSchema = Schema.Array(
  Schema.Array(text(MAX_APPROVAL_QUESTION_BYTES)).check(
    Schema.isBetweenLength(1, 8),
  ),
).check(Schema.isBetweenLength(1, MAX_APPROVAL_QUESTIONS));
const revision = aggregateRevisionEffectSchema.check(
  Schema.isPattern(/^[12]$/u),
);

const resolutionEffectSchema = Schema.Struct({
  /** The person who decided, or `node` for an expiry or a stop. */
  actorId: id,
  answer: Schema.optional(text(MAX_APPROVAL_ANSWER_BYTES)),
  /** Each question's answer, for a request that names its questions. */
  answers: Schema.optional(approvalAnswersEffectSchema),
  forSession: Schema.optional(Schema.Literal(true)),
  /** The Project guard revision whose grant admitted a coordinator's answer (D-199). */
  guardRevision: Schema.optional(aggregateRevisionEffectSchema),
  reason: Schema.optional(text(MAX_APPROVAL_REASON_BYTES)),
  resolvedAt: recordedAtEffectSchema,
});

const resolutionMatches = ({
  forSessionOffered,
  kind,
  resolution,
  revision: current,
  status,
}: {
  readonly forSessionOffered: boolean;
  readonly kind: string;
  readonly resolution?: typeof resolutionEffectSchema.Type;
  readonly revision: string;
  readonly status: string;
}): boolean => {
  if (status === "pending") return current === "1" && resolution === undefined;
  if (current !== "2" || resolution === undefined) return false;
  if ((resolution.answer !== undefined) !== (status === "answered"))
    return false;
  if (
    resolution.forSession === true &&
    (!forSessionOffered || status !== "approved")
  )
    return false;
  if (status === "answered") return kind === "question";
  if (status === "approved") return kind !== "question";
  return true;
};

/**
 * One request a running worker holds open for a person: a command or patch
 * to approve, a tool call outside its profile, or a question. The digest
 * binds a decision to the request a person read.
 */
export const approvalEffectSchema = Schema.Struct({
  approvalId: id,
  createdAt: recordedAtEffectSchema,
  executor: Schema.Literals(APPROVAL_EXECUTOR_IDS),
  expiresAt: recordedAtEffectSchema,
  /** Whether the vendor can apply an approval to the rest of the Session. */
  forSessionOffered: Schema.Boolean,
  kind: approvalKindEffectSchema,
  options: optionsEffectSchema,
  /** The questions one by one, with their options' descriptions; a question request alone names them. */
  questions: questionsEffectSchema,
  /** The worker's own explanation, when it gave one. */
  reason: Schema.optional(text(MAX_APPROVAL_REASON_BYTES)),
  requestDigest: approvalDigestEffectSchema,
  resolution: Schema.optional(resolutionEffectSchema),
  revision,
  schemaVersion: Schema.Literal(APPROVAL_SCHEMA_VERSION),
  sessionId: id,
  status: approvalStatusEffectSchema,
  summary: text(MAX_APPROVAL_SUMMARY_BYTES),
  turnId: id,
  workspaceId: id,
}).check(
  Schema.makeFilter(
    (value) =>
      Date.parse(value.expiresAt) > Date.parse(value.createdAt) &&
      (value.options === undefined || value.kind === "question") &&
      (value.questions === undefined || value.kind === "question") &&
      (value.resolution?.answers === undefined ||
        value.resolution.answers.length === value.questions?.length) &&
      resolutionMatches(value),
    { expected: "a consistent approval lifecycle" },
  ),
);

/**
 * What a person or a bot reads to answer a Session that waits on a prompt: the
 * approval's identity, kind, bounded text and options. It carries no digest
 * and no resolution; `approval.show` returns the whole record. A Session
 * listing names the prompt without `summary` and `options`, so a page of
 * Sessions stays small; `session.show` returns the text.
 */
export const approvalPromptEffectSchema = Schema.Struct({
  approvalId: id,
  expiresAt: recordedAtEffectSchema,
  kind: approvalKindEffectSchema,
  options: optionsEffectSchema,
  summary: Schema.optional(text(MAX_APPROVAL_SUMMARY_BYTES)),
});

export const approvalListParametersEffectSchema = Schema.Struct({
  limit: Schema.Int.check(
    Schema.isBetween({ maximum: MAX_APPROVAL_PAGE_SIZE, minimum: 1 }),
  ),
  /** `true` (the default) lists pending requests; `false` adds the latest resolved ones. */
  pendingOnly: Schema.optional(Schema.Boolean),
  sessionId: Schema.optional(id),
});
export const approvalShowParametersEffectSchema = Schema.Struct({
  approvalId: id,
});
/** What a person decides about a request; an inbox answer repeats these fields. */
export const approvalDecisionFieldsEffectSchema = {
  answer: Schema.optional(text(MAX_APPROVAL_ANSWER_BYTES)),
  /** Each question's answer, in order, for a request that names its questions; `answer` still holds them as one text. */
  answers: Schema.optional(approvalAnswersEffectSchema),
  commandId: id,
  decision: approvalDecisionEffectSchema,
  reason: Schema.optional(text(MAX_APPROVAL_REASON_BYTES)),
  /** The digest of the request the person read; the Node refuses any other. */
  requestDigest: approvalDigestEffectSchema,
};
export const approvalDecisionConsistentEffectFilter = Schema.makeFilter(
  (value: {
    readonly answer?: string;
    readonly answers?: readonly (readonly string[])[];
    readonly decision: typeof approvalDecisionEffectSchema.Type;
    readonly reason?: string;
  }) =>
    (value.answer !== undefined) === (value.decision === "answer") &&
    (value.answers === undefined || value.decision === "answer") &&
    (value.reason === undefined || value.decision === "deny"),
  { expected: "an answer only to answer, a reason only to deny" },
);
export const approvalRespondParametersEffectSchema = Schema.Struct({
  approvalId: id,
  ...approvalDecisionFieldsEffectSchema,
}).check(approvalDecisionConsistentEffectFilter);

export const approvalRequestEffectSchema = Schema.Union([
  Schema.Struct({
    method: Schema.Literal("approval.list"),
    parameters: approvalListParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("approval.respond"),
    parameters: approvalRespondParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("approval.show"),
    parameters: approvalShowParametersEffectSchema,
  }),
]);
