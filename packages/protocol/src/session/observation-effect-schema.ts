import * as Schema from "effect/Schema";

import {
  protocolIdentifierEffectSchema,
  recordedAtEffectSchema,
} from "../envelope/effect-schema.js";

import {
  MAX_SESSION_OBSERVE_IDS,
  MAX_SESSION_OBSERVE_ITEMS,
  MAX_SESSION_STALL_AFTER_SECONDS,
  MIN_SESSION_STALL_AFTER_SECONDS,
  SESSION_ATTENTION_VALUES,
} from "./policy.js";

/**
 * A registered executor id: lowercase kebab text. The Node's executor registry
 * decides which ids exist and fails an unregistered one closed.
 */
export const sessionExecutorKindEffectSchema = Schema.String.check(
  Schema.isPattern(/^[a-z][a-z0-9-]{0,62}$/u),
);

const countEffectSchema = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const measuredEffectSchema = Schema.optional(countEffectSchema);

export const sessionObserveParametersEffectSchema = Schema.Struct({
  sessionIds: Schema.optional(
    Schema.Array(protocolIdentifierEffectSchema).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(MAX_SESSION_OBSERVE_IDS),
    ),
  ),
  stallAfterSeconds: Schema.optional(
    Schema.Int.check(
      Schema.isGreaterThanOrEqualTo(MIN_SESSION_STALL_AFTER_SECONDS),
      Schema.isLessThanOrEqualTo(MAX_SESSION_STALL_AFTER_SECONDS),
    ),
  ),
});

/** Runtime record kinds; observation never carries prompt or model text. */
const sessionActivityEffectSchema = Schema.Struct({
  declinedRequests: countEffectSchema,
  eventCount: countEffectSchema,
  idleMilliseconds: countEffectSchema,
  lastEventAt: Schema.optional(recordedAtEffectSchema),
  lastEventKind: Schema.optional(
    Schema.String.check(Schema.isBetweenLength(1, 128)),
  ),
});

/** A value the platform cannot measure is absent, never zero. */
const sessionProcessObservationEffectSchema = Schema.Struct({
  cpuTimeMilliseconds: measuredEffectSchema,
  processCount: measuredEffectSchema,
  rssBytes: measuredEffectSchema,
  wallTimeMilliseconds: measuredEffectSchema,
});

const sessionTurnObservationEffectSchema = Schema.Struct({
  elapsedMilliseconds: countEffectSchema,
  runtimeTurnId: Schema.String.check(Schema.isBetweenLength(1, 256)),
  startedAt: recordedAtEffectSchema,
  turnId: protocolIdentifierEffectSchema,
});

const sessionRuntimeObservationEffectSchema = Schema.Struct({
  activity: sessionActivityEffectSchema,
  health: Schema.Literals(["idle", "stalled", "working"]),
  process: Schema.optional(sessionProcessObservationEffectSchema),
  runtime: sessionExecutorKindEffectSchema,
  runtimeThreadId: Schema.String.check(Schema.isBetweenLength(1, 256)),
  startedAt: recordedAtEffectSchema,
  turn: Schema.optional(sessionTurnObservationEffectSchema),
});

/**
 * A requested Session without a live runtime carries no runtime field;
 * `attention` is absent when the Session needs nothing.
 */
export const sessionObservationEffectSchema = Schema.Struct({
  attention: Schema.optional(Schema.Literals(SESSION_ATTENTION_VALUES)),
  runtime: Schema.optional(sessionRuntimeObservationEffectSchema),
  sessionId: protocolIdentifierEffectSchema,
});

export const sessionObserveResultEffectSchema = Schema.Struct({
  items: Schema.Array(sessionObservationEffectSchema).check(
    Schema.isMaxLength(MAX_SESSION_OBSERVE_ITEMS),
  ),
  method: Schema.Literal("session.observe"),
  observedAt: recordedAtEffectSchema,
  stallAfterSeconds: Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(MIN_SESSION_STALL_AFTER_SECONDS),
    Schema.isLessThanOrEqualTo(MAX_SESSION_STALL_AFTER_SECONDS),
  ),
});
