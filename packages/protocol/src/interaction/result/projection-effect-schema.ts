import * as Schema from "effect/Schema";

import { protocolIdentifierEffectSchema as id } from "../../envelope/effect-schema.js";
import {
  interactionAnswerEffectSchema,
  interactionBodyEffectSchema,
  interactionLifecycleStatusEffectSchema,
  interactionOptionsEffectSchema,
  interactionOriginEffectSchema,
  interactionRevisionEffectSchema,
  interactionSubjectEffectSchema,
  interactionTimestampEffectSchema as timestamp,
} from "../request/effect-schema.js";

export const interactionDigestEffectSchema = Schema.String.check(
  Schema.isPattern(/^sha256:[a-f0-9]{64}$/u),
);
const fields = {
  activationId: Schema.Null,
  answeredAt: Schema.NullOr(timestamp),
  answerSchemaDigest: interactionDigestEffectSchema,
  body: interactionBodyEffectSchema,
  createdAt: timestamp,
  expiresAt: Schema.NullOr(timestamp),
  interactionId: id,
  lifecycleStatus: interactionLifecycleStatusEffectSchema,
  origin: interactionOriginEffectSchema,
  projectId: id,
  requestingActorId: id,
  revision: interactionRevisionEffectSchema,
  schemaVersion: Schema.Literal("maia.interaction/v1"),
  sessionId: id,
  subject: interactionSubjectEffectSchema,
  wakeDisposition: Schema.Literal("record-only"),
};
const question = { ...fields, kind: Schema.Literal("question") };
const selection = {
  ...fields,
  kind: Schema.Literal("selection"),
  options: interactionOptionsEffectSchema,
};
const projection = Schema.Union([
  Schema.Struct(question),
  Schema.Struct(selection),
]);
const lifecycleMatches = (value: typeof projection.Type): boolean => {
  if (
    value.expiresAt !== null &&
    Date.parse(value.expiresAt) <= Date.parse(value.createdAt)
  )
    return false;
  switch (value.lifecycleStatus) {
    case "pending":
      return value.revision === "1" && value.answeredAt === null;
    case "expired":
      return (
        value.revision === "1" &&
        value.answeredAt === null &&
        value.expiresAt !== null
      );
    case "cancelled":
      return value.revision === "2" && value.answeredAt === null;
    case "answered":
      return (
        value.revision === "2" &&
        value.answeredAt !== null &&
        Date.parse(value.answeredAt) >= Date.parse(value.createdAt) &&
        (value.expiresAt === null ||
          Date.parse(value.answeredAt) < Date.parse(value.expiresAt))
      );
  }
};

/** Safe for lists and ordinary create/cancel results; never contains an answer. */
export const interactionProjectionEffectSchema = projection.check(
  Schema.makeFilter(lifecycleMatches),
);
const response = {
  answer: Schema.optional(interactionAnswerEffectSchema),
  respondingActorId: Schema.optional(id),
  responseDigest: Schema.optional(interactionDigestEffectSchema),
};
const detail = Schema.Union([
  Schema.Struct({ ...question, ...response }),
  Schema.Struct({ ...selection, ...response }),
]);
const responseMatches = (value: typeof detail.Type): boolean => {
  if (value.lifecycleStatus !== "answered") {
    return (
      value.answer === undefined &&
      value.respondingActorId === undefined &&
      value.responseDigest === undefined
    );
  }
  if (
    value.answer === undefined ||
    value.respondingActorId !== value.requestingActorId ||
    value.responseDigest === undefined
  )
    return false;
  if (value.kind === "question") return value.answer.kind === "text";
  const allowed = new Set(value.options.map((option) => option.optionId));
  return (
    value.answer.kind === "selection" &&
    value.answer.optionIds.every((optionId) => allowed.has(optionId))
  );
};

/** Authorized show/respond results carry this same-principal detail. */
export const interactionDetailEffectSchema = detail.check(
  Schema.makeFilter(
    (value) => lifecycleMatches(value) && responseMatches(value),
  ),
);
