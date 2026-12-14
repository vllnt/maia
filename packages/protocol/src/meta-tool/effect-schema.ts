import * as Schema from "effect/Schema";

import { protocolIdentifierEffectSchema } from "../envelope/effect-schema.js";
import { operationIdEffectSchema } from "../session-command/effect-schema.js";

import {
  MAX_META_TOOL_GRANT_DOMAINS,
  MAX_META_TOOL_GRANT_OPERATIONS,
  MAX_META_TOOL_QUERY_LENGTH,
  MAX_META_TOOL_SEARCH_RESULTS,
  MAX_META_TOOL_SUMMARY_LENGTH,
  MAX_META_TOOL_TEXT_LENGTH,
  MAX_META_TOOL_WAIT_TIMEOUT_MS,
  META_TOOL_ASK_RISK_CLASSES,
  META_TOOL_DIRECT_RISK_CLASSES,
  META_TOOL_RISK_CLASSES,
} from "./policy.js";

/** Text with no control character, such as a line feed. */
const text = (maximum: number) =>
  Schema.String.check(
    Schema.isBetweenLength(1, maximum),
    Schema.isPattern(/^[^\p{Cc}]+$/u),
  );

const distinct = Schema.makeFilter(
  (values: readonly string[]) => new Set(values).size === values.length,
  { expected: "distinct values" },
);

/** A feature ID from the registry, the domain the catalog lock files an operation under. */
const domain = Schema.String.check(
  Schema.isMaxLength(64),
  Schema.isPattern(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u),
);

const riskClass = Schema.Literals(META_TOOL_RISK_CLASSES);
const directRisk = Schema.Literals(META_TOOL_DIRECT_RISK_CLASSES);
const askRisk = Schema.Literals(META_TOOL_ASK_RISK_CLASSES);

/** The parameters the operation's own request schema validates; `describe` names that schema. */
const operationInput = Schema.Record(Schema.String, Schema.Unknown);

/** The idempotency key: a retry with the same key reconciles the first attempt and never repeats the work. */
const commandId = protocolIdentifierEffectSchema;

/**
 * What an agent may reach: every operation it names, and every operation of
 * each domain it names. Search and describe reach nothing outside it.
 */
export const metaToolGrantEffectSchema = Schema.Struct({
  domains: Schema.Array(domain).check(
    Schema.isMaxLength(MAX_META_TOOL_GRANT_DOMAINS),
    distinct,
  ),
  operations: Schema.Array(operationIdEffectSchema).check(
    Schema.isMaxLength(MAX_META_TOOL_GRANT_OPERATIONS),
    distinct,
  ),
});

/** One search match: enough to choose an operation, never its schema. */
export const metaToolSearchEntryEffectSchema = Schema.Struct({
  domain,
  operation: operationIdEffectSchema,
  risk: riskClass,
  summary: Schema.optional(text(MAX_META_TOOL_SUMMARY_LENGTH)),
});

const describedFields = {
  description: Schema.optional(text(MAX_META_TOOL_TEXT_LENGTH)),
  domain,
  /** The draft-07 JSON Schema of the operation's parameters. */
  inputSchema: Schema.Record(Schema.String, Schema.Unknown),
  operation: operationIdEffectSchema,
  risk: riskClass,
};

/** What `describe` answers for one operation inside the grant. */
export const metaToolDescriptionEffectSchema = Schema.Struct(describedFields);

/** An operation outside the grant answers the same as a missing one. */
const notFound = <const TTool extends string>(tool: TTool) =>
  Schema.Struct({
    operation: operationIdEffectSchema,
    outcome: Schema.Literal("not-found"),
    tool: Schema.Literal(tool),
  });

export const metaToolSearchInputEffectSchema = Schema.Struct({
  limit: Schema.optional(
    Schema.Int.check(
      Schema.isBetween({ maximum: MAX_META_TOOL_SEARCH_RESULTS, minimum: 1 }),
    ),
  ),
  query: text(MAX_META_TOOL_QUERY_LENGTH),
});

/** `truncated`: more operations matched than `limit` allowed. */
export const metaToolSearchResultEffectSchema = Schema.Struct({
  matches: Schema.Array(metaToolSearchEntryEffectSchema).check(
    Schema.isMaxLength(MAX_META_TOOL_SEARCH_RESULTS),
  ),
  tool: Schema.Literal("search"),
  truncated: Schema.Boolean,
});

export const metaToolDescribeInputEffectSchema = Schema.Struct({
  operation: operationIdEffectSchema,
});

export const metaToolDescribeResultEffectSchema = Schema.Union([
  Schema.Struct({
    ...describedFields,
    outcome: Schema.Literal("described"),
    tool: Schema.Literal("describe"),
  }),
  notFound("describe"),
]);

const invocationFields = {
  commandId,
  input: operationInput,
  operation: operationIdEffectSchema,
};

export const metaToolPreviewInputEffectSchema = Schema.Struct(invocationFields);

/**
 * `summary` says what a call would change. `next` is the tool that runs it:
 * `call` for a direct risk, `ask` for one a person confirms.
 */
export const metaToolPreviewResultEffectSchema = Schema.Union([
  Schema.Struct({
    commandId,
    next: Schema.Literal("call"),
    operation: operationIdEffectSchema,
    outcome: Schema.Literal("previewed"),
    risk: directRisk,
    summary: text(MAX_META_TOOL_TEXT_LENGTH),
    tool: Schema.Literal("preview"),
  }),
  Schema.Struct({
    commandId,
    next: Schema.Literal("ask"),
    operation: operationIdEffectSchema,
    outcome: Schema.Literal("previewed"),
    risk: askRisk,
    summary: text(MAX_META_TOOL_TEXT_LENGTH),
    tool: Schema.Literal("preview"),
  }),
  notFound("preview"),
]);

export const metaToolCallInputEffectSchema = Schema.Struct(invocationFields);

/** A run or task `wait` follows until it settles. */
export const metaToolWaitTargetEffectSchema = Schema.Struct({
  id: protocolIdentifierEffectSchema,
  kind: Schema.Literals(["run", "task"]),
});

/**
 * A call that ran answers `completed` with the operation's result, or
 * `accepted` with the run or task to wait on. A direct risk alone runs: an
 * `R2` or `R3` operation answers `ask-required`, never a success, so an agent
 * never confirms one itself.
 */
export const metaToolCallResultEffectSchema = Schema.Union([
  Schema.Struct({
    commandId,
    operation: operationIdEffectSchema,
    outcome: Schema.Literal("completed"),
    result: Schema.Unknown,
    risk: directRisk,
    tool: Schema.Literal("call"),
  }),
  Schema.Struct({
    commandId,
    operation: operationIdEffectSchema,
    outcome: Schema.Literal("accepted"),
    risk: directRisk,
    tool: Schema.Literal("call"),
    waitFor: metaToolWaitTargetEffectSchema,
  }),
  Schema.Struct({
    commandId,
    operation: operationIdEffectSchema,
    outcome: Schema.Literal("ask-required"),
    risk: askRisk,
    tool: Schema.Literal("call"),
  }),
  notFound("call"),
]);

export const metaToolWaitInputEffectSchema = Schema.Struct({
  target: metaToolWaitTargetEffectSchema,
  timeoutMs: Schema.Int.check(
    Schema.isBetween({ maximum: MAX_META_TOOL_WAIT_TIMEOUT_MS, minimum: 1 }),
  ),
});

/** `state`: the terminal state the run or task settled in. */
export const metaToolWaitResultEffectSchema = Schema.Union([
  Schema.Struct({
    outcome: Schema.Literal("settled"),
    state: Schema.String.check(
      Schema.isMaxLength(64),
      Schema.isPattern(/^[a-z][a-z-]*$/u),
    ),
    target: metaToolWaitTargetEffectSchema,
    tool: Schema.Literal("wait"),
  }),
  Schema.Struct({
    outcome: Schema.Literal("timed-out"),
    target: metaToolWaitTargetEffectSchema,
    tool: Schema.Literal("wait"),
  }),
]);

/** `reason`: why the agent asks, shown to the person who answers. */
export const metaToolAskInputEffectSchema = Schema.Struct({
  ...invocationFields,
  reason: text(MAX_META_TOOL_TEXT_LENGTH),
});

export const metaToolAskResultEffectSchema = Schema.Union([
  Schema.Struct({
    askId: protocolIdentifierEffectSchema,
    commandId,
    operation: operationIdEffectSchema,
    outcome: Schema.Literal("opened"),
    tool: Schema.Literal("ask"),
  }),
  notFound("ask"),
]);
