import * as Schema from "effect/Schema";

import {
  aggregateRevisionEffectSchema as revision,
  protocolIdentifierEffectSchema as id,
  recordedAtEffectSchema,
} from "../envelope/effect-schema.js";

/** A Node as the updater's config names it, which is also the key of its state. */
const nodeName = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,31}$/u),
);
/** A release version as the updater records it. */
const version = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9.+-]{0,63}$/u),
);
const reason = Schema.String.check(Schema.isMaxLength(256));
const REPAIR_TEXT_LIMIT = 2048;

/**
 * What the updater on this machine remembers about one Node it maintains:
 * the version it last saw or put there and when, the version a rollback took
 * out (never installed again), an install under way or left unfinished, the
 * open repair that holds every update, and whether a rollback waits for the
 * next updater run.
 */
const updaterNodeFields = {
  failed: Schema.optional(version),
  installing: Schema.optional(version),
  name: nodeName,
  reachedAt: Schema.optional(recordedAtEffectSchema),
  repair: Schema.optional(
    Schema.String.check(Schema.isMaxLength(REPAIR_TEXT_LIMIT)),
  ),
  rollbackRequested: Schema.optional(Schema.Boolean),
  version: Schema.optional(version),
  watching: Schema.optional(version),
};
const updaterNode = Schema.Struct(updaterNodeFields);

/**
 * What the updater on this machine says about one Node of a fleet listing:
 * its record as `node.update.show` gives it, beside whether updates stay
 * paused and why, or `unknown` with the reason when no single record fits the
 * Node or the updater's state fails to load. A Node the updater holds no
 * record of carries none.
 */
export const nodeUpdateStateEffectSchema = Schema.Union([
  Schema.Struct({
    ...updaterNodeFields,
    paused: Schema.Boolean,
    pauseReason: Schema.optional(reason),
    state: Schema.Literal("recorded"),
  }),
  Schema.Struct({ reason, state: Schema.Literal("unknown") }),
]);

/** The exact action a confirmation repeats: the rollback of one Node from the version the preview saw. */
const confirmation = {
  commandId: id,
  from: version,
  inputDigest: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
  node: nodeName,
  proof: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u)),
  revision,
  validUntil: recordedAtEffectSchema,
};

export const nodeUpdateShowParametersEffectSchema = Schema.Record(
  Schema.String,
  Schema.Never,
);
export const nodeUpdateShowResultEffectSchema = Schema.Struct({
  method: Schema.Literal("node.update.show"),
  nodes: Schema.Array(updaterNode).check(Schema.isMaxLength(64)),
  paused: Schema.Boolean,
  reason: Schema.optional(reason),
  revision,
});

export const nodeUpdatePauseParametersEffectSchema = Schema.Struct({
  commandId: id,
  reason: Schema.optional(reason),
});
export const nodeUpdatePauseResultEffectSchema = Schema.Struct({
  method: Schema.Literal("node.update.pause"),
  paused: Schema.Literal(true),
  reason: Schema.optional(reason),
  receiptId: id,
  replayed: Schema.Boolean,
  revision,
});

export const nodeUpdateResumeParametersEffectSchema = Schema.Struct({
  commandId: id,
});
export const nodeUpdateResumeResultEffectSchema = Schema.Struct({
  method: Schema.Literal("node.update.resume"),
  paused: Schema.Literal(false),
  receiptId: id,
  replayed: Schema.Boolean,
  revision,
});

export const nodeUpdateRollbackPreviewParametersEffectSchema = Schema.Struct({
  commandId: id,
  node: nodeName,
});
export const nodeUpdateRollbackPreviewResultEffectSchema = Schema.Struct({
  ...confirmation,
  method: Schema.Literal("node.update.rollback.preview"),
});

export const nodeUpdateRollbackConfirmParametersEffectSchema =
  Schema.Struct(confirmation);
export const nodeUpdateRollbackConfirmResultEffectSchema = Schema.Struct({
  from: version,
  method: Schema.Literal("node.update.rollback.confirm"),
  node: nodeName,
  receiptId: id,
  replayed: Schema.Boolean,
  revision,
});

export const nodeUpdateRequestEffectSchema = Schema.Union([
  Schema.Struct({
    method: Schema.Literal("node.update.show"),
    parameters: nodeUpdateShowParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("node.update.pause"),
    parameters: nodeUpdatePauseParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("node.update.resume"),
    parameters: nodeUpdateResumeParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("node.update.rollback.preview"),
    parameters: nodeUpdateRollbackPreviewParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("node.update.rollback.confirm"),
    parameters: nodeUpdateRollbackConfirmParametersEffectSchema,
  }),
]);
export const nodeUpdateResultEffectSchema = Schema.Union([
  nodeUpdateShowResultEffectSchema,
  nodeUpdatePauseResultEffectSchema,
  nodeUpdateResumeResultEffectSchema,
  nodeUpdateRollbackPreviewResultEffectSchema,
  nodeUpdateRollbackConfirmResultEffectSchema,
]);
