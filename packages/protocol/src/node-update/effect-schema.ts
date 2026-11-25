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
/** A release channel as the updater's config names it. */
const channel = Schema.String.check(
  Schema.isPattern(/^[a-z][a-z0-9-]{0,31}$/u),
);

/**
 * What the updater does with a release it finds. `automatic` installs it;
 * `notify` and `manual` install nothing by themselves and leave the release
 * for a person. The updater treats the last two alike: they differ in what a
 * client shows.
 */
const updatePolicy = Schema.Literals(["automatic", "notify", "manual"]);

/**
 * The update policy as the updater would apply it. `unreadable` is present
 * when its file fails to open or holds anything but one policy word: the
 * updater then installs nothing, so `value` is `manual`. `revision` is the
 * revision of the policy's own stream, which `node.update.policy.set` checks.
 */
const policyState = {
  revision,
  unreadable: Schema.optional(Schema.Literal(true)),
  value: updatePolicy,
};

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

/** The exact action an update confirmation repeats: one Node moves from the version the preview saw to the release it named. */
const applyConfirmation = { ...confirmation, to: version };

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

/**
 * What the updater last found, read from its own files without a network call.
 * `available` and `checkedAt` are what its last run recorded, `null` before
 * one did. `node` is this Node's entry in the updater's records, `null` when
 * it has none. `paused` is `null` or carries the reason as `node.update.show`
 * does. `requested` is `null`, or the release a person asked the updater to
 * install on `node` and when; the updater drops it once the Node reaches the
 * release, the install fails, the channel names another release, or a day
 * passes. `web` is `null` when the updater keeps no record of the web app of
 * this machine; otherwise `live` is the release its swap program last
 * reported live and when, and `failure` is the last failed web step: the
 * release it tried, when, one sentence on why and the count of steps that
 * failed for that release in a row. Either is `null` when the updater holds
 * none.
 * `revision` is the stream revision `node.update.show` gives.
 */
export const nodeUpdateCheckResultEffectSchema = Schema.Struct({
  available: Schema.NullOr(version),
  channel,
  checkedAt: Schema.NullOr(recordedAtEffectSchema),
  current: version,
  method: Schema.Literal("node.update.check"),
  node: Schema.NullOr(nodeName),
  paused: Schema.NullOr(Schema.Struct({ reason: Schema.optional(reason) })),
  policy: Schema.Struct(policyState),
  requested: Schema.NullOr(
    Schema.Struct({ at: recordedAtEffectSchema, version }),
  ),
  revision,
  web: Schema.NullOr(
    Schema.Struct({
      failure: Schema.NullOr(
        Schema.Struct({
          at: recordedAtEffectSchema,
          attempts: Schema.Int.check(
            Schema.isBetween({ maximum: 1000, minimum: 1 }),
          ),
          text: reason,
          version,
        }),
      ),
      live: Schema.NullOr(
        Schema.Struct({ at: recordedAtEffectSchema, version }),
      ),
    }),
  ),
});

export const nodeUpdatePolicyGetResultEffectSchema = Schema.Struct({
  ...policyState,
  method: Schema.Literal("node.update.policy.get"),
});

export const nodeUpdatePolicySetParametersEffectSchema = Schema.Struct({
  commandId: id,
  revision,
  value: updatePolicy,
});
export const nodeUpdatePolicySetResultEffectSchema = Schema.Struct({
  method: Schema.Literal("node.update.policy.set"),
  receiptId: id,
  replayed: Schema.Boolean,
  revision,
  value: updatePolicy,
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

export const nodeUpdateApplyPreviewParametersEffectSchema =
  nodeUpdateRollbackPreviewParametersEffectSchema;
export const nodeUpdateApplyPreviewResultEffectSchema = Schema.Struct({
  ...applyConfirmation,
  method: Schema.Literal("node.update.apply.preview"),
});

export const nodeUpdateApplyConfirmParametersEffectSchema =
  Schema.Struct(applyConfirmation);
export const nodeUpdateApplyConfirmResultEffectSchema = Schema.Struct({
  from: version,
  method: Schema.Literal("node.update.apply.confirm"),
  node: nodeName,
  receiptId: id,
  replayed: Schema.Boolean,
  revision,
  to: version,
});

export const nodeUpdateRequestEffectSchema = Schema.Union([
  Schema.Struct({
    method: Schema.Literal("node.update.show"),
    parameters: nodeUpdateShowParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("node.update.check"),
    parameters: nodeUpdateShowParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("node.update.policy.get"),
    parameters: nodeUpdateShowParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("node.update.policy.set"),
    parameters: nodeUpdatePolicySetParametersEffectSchema,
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
  Schema.Struct({
    method: Schema.Literal("node.update.apply.preview"),
    parameters: nodeUpdateApplyPreviewParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("node.update.apply.confirm"),
    parameters: nodeUpdateApplyConfirmParametersEffectSchema,
  }),
]);
export const nodeUpdateResultEffectSchema = Schema.Union([
  nodeUpdateShowResultEffectSchema,
  nodeUpdateCheckResultEffectSchema,
  nodeUpdatePolicyGetResultEffectSchema,
  nodeUpdatePolicySetResultEffectSchema,
  nodeUpdatePauseResultEffectSchema,
  nodeUpdateResumeResultEffectSchema,
  nodeUpdateRollbackPreviewResultEffectSchema,
  nodeUpdateRollbackConfirmResultEffectSchema,
  nodeUpdateApplyPreviewResultEffectSchema,
  nodeUpdateApplyConfirmResultEffectSchema,
]);
