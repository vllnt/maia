import * as Schema from "effect/Schema";

import { aggregateRevisionEffectSchema } from "../aggregate/revision-effect-schema.js";
import { protocolIdentifierEffectSchema as id } from "../envelope/envelope-effect-schema.js";
import { recordedAtEffectSchema } from "../temporal/recorded-at.js";

export const interactionRevisionEffectSchema =
  aggregateRevisionEffectSchema.check(Schema.isPattern(/^[1-9]\d*$/u));
const encoder = new TextEncoder();
// LF, CRLF and tabs are text formatting, not terminal authority.
const terminalControls =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]|\r(?!\n)/u;
// eslint-disable-next-line no-control-regex
const labelControls = /[\u0000-\u001F\u007F-\u009F\u2028\u2029]/u;
const label = (maximum: number) =>
  Schema.String.check(
    Schema.isLengthBetween(1, maximum),
    Schema.makeFilter((value) => !labelControls.test(value)),
  );
const multiline = (maximumBytes: number) =>
  Schema.String.check(
    Schema.isMinLength(1),
    Schema.makeFilter(
      (value) =>
        encoder.encode(value).byteLength <= maximumBytes &&
        !terminalControls.test(value),
    ),
  );
export const interactionBodyEffectSchema = multiline(4096);
export const interactionSubjectEffectSchema = label(240);
export const interactionOriginEffectSchema = Schema.Struct({
  kind: Schema.Literal("external-cli"),
});
export const interactionTimestampEffectSchema = recordedAtEffectSchema.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u),
);
export const interactionLifecycleStatusEffectSchema = Schema.Literals([
  "pending",
  "answered",
  "cancelled",
  "expired",
]);
const optionId = Schema.String.check(
  Schema.isPattern(/^[a-z][a-z0-9_-]{0,31}$/u),
);
export const interactionOptionsEffectSchema = Schema.Array(
  Schema.Struct({ label: label(80), optionId }),
).check(
  Schema.isLengthBetween(2, 8),
  Schema.makeFilter(
    (values) =>
      new Set(values.map((value) => value.optionId)).size === values.length,
  ),
);
const create = {
  body: interactionBodyEffectSchema,
  commandId: id,
  expectedSessionRevision: interactionRevisionEffectSchema,
  expiresAt: Schema.optional(interactionTimestampEffectSchema),
  origin: interactionOriginEffectSchema,
  projectId: id,
  sessionId: id,
  subject: interactionSubjectEffectSchema,
};

export const interactionCreateParametersEffectSchema = Schema.Union([
  Schema.Struct({ ...create, kind: Schema.Literal("question") }),
  Schema.Struct({
    ...create,
    kind: Schema.Literal("selection"),
    options: interactionOptionsEffectSchema,
  }),
]);
export const interactionListParametersEffectSchema = Schema.Struct({
  afterCursor: Schema.optional(id),
  lifecycleStatus: Schema.optional(interactionLifecycleStatusEffectSchema),
  limit: Schema.Int.check(Schema.isBetween({ maximum: 100, minimum: 1 })),
  projectId: id,
  sessionId: id,
});
export const interactionShowParametersEffectSchema = Schema.Struct({
  interactionId: id,
});
export const interactionAnswerEffectSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("text"), value: multiline(16_384) }),
  Schema.Struct({
    kind: Schema.Literal("selection"),
    optionIds: Schema.Array(optionId).check(
      Schema.isLengthBetween(1, 8),
      Schema.makeFilter((values) => new Set(values).size === values.length),
    ),
  }),
]);
const mutation = {
  commandId: id,
  expectedRevision: interactionRevisionEffectSchema,
  interactionId: id,
};
export const interactionRespondParametersEffectSchema = Schema.Struct({
  ...mutation,
  answer: interactionAnswerEffectSchema,
});
export const interactionCancelParametersEffectSchema = Schema.Struct(mutation);

export const interactionRequestEffectSchema = Schema.Union([
  Schema.Struct({
    method: Schema.Literal("interaction.cancel"),
    parameters: interactionCancelParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("interaction.create"),
    parameters: interactionCreateParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("interaction.list"),
    parameters: interactionListParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("interaction.respond"),
    parameters: interactionRespondParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("interaction.show"),
    parameters: interactionShowParametersEffectSchema,
  }),
]);
