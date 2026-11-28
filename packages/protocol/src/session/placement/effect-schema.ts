import * as Schema from "effect/Schema";

import {
  protocolRefusalChecks,
  protocolRefusalFields,
  recordedAtEffectSchema,
} from "../../envelope/effect-schema.js";
import { sessionExecutorKindEffectSchema } from "../effect-schema.js";

/** Which executor to place: its id, which the Node's registry decides exists. */
export const sessionPlacementShowParametersEffectSchema = Schema.Struct({
  executor: sessionExecutorKindEffectSchema,
});

const percentEffectSchema = Schema.Number.check(
  Schema.isBetween({ maximum: 100, minimum: 0 }),
);

/**
 * What the Node's host read for this answer: the same three readings
 * `node.status` carries, and when the Node read them. A host that cannot read
 * one sends none, never a zero.
 */
const placementHostEffectSchema = Schema.Struct({
  diskFreePercent: percentEffectSchema,
  loadPerCpu: Schema.Number.check(Schema.isGreaterThanOrEqualTo(0)),
  memoryAvailablePercent: percentEffectSchema,
  observedAt: recordedAtEffectSchema,
});

const figureEffectSchema = Schema.Number.check(
  Schema.isGreaterThanOrEqualTo(0),
);

/**
 * The limit that refuses, as fields in the vocabulary of the error a create
 * fails with: its `code`, and its `saturation` and `resource` under the same
 * rules. `measured` is the reading that refuses and `required` the limit the
 * Node set for it, in the units of `capacity`: the free disk or the available
 * memory in percent and the least the Node needs, the load per CPU and the
 * most it allows, or the active Sessions and the most it runs. A host that
 * could not take the reading sends the `resource` and no figures; a refusal
 * that holds no number sends the `code` alone. It never carries the sentence,
 * a path or a name.
 */
const placementRefusalEffectSchema = Schema.Struct({
  ...protocolRefusalFields,
  measured: Schema.optional(figureEffectSchema),
  required: Schema.optional(figureEffectSchema),
}).check(
  ...protocolRefusalChecks,
  Schema.makeFilter(
    (refusal) =>
      (refusal.measured === undefined) === (refusal.required === undefined),
    { expected: "a measured reading and its required limit together" },
  ),
  Schema.makeFilter(
    (refusal) => refusal.measured === undefined || refusal.code === "saturated",
    { expected: "figures only on a saturated refusal" },
  ),
);

/** What a Node says of itself for one executor: capacity, executor availability and sign-in. */
export const sessionPlacementShowResultEffectSchema = Schema.Struct({
  /** The Node's room for another Session: the Sessions it runs against its limit, and its host. */
  capacity: Schema.Struct({
    activeSessions: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    host: Schema.optional(placementHostEffectSchema),
    maximumActiveSessions: Schema.Int.check(
      Schema.isBetween({ maximum: 64, minimum: 1 }),
    ),
  }),
  /** Whether the Node registers the executor, and the count of its accounts that can take a Session now. */
  executor: Schema.Struct({
    accounts: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    id: sessionExecutorKindEffectSchema,
    registered: Schema.Boolean,
  }),
  /**
   * Sign-in of the executor's enabled accounts, as `connection.executors.list`
   * reports it: `signed-in` when one answered its last usage read, `unknown`
   * when none did but one was never read, `signed-out` when each lacks a
   * login or no account exists.
   */
  login: Schema.Literals(["signed-in", "signed-out", "unknown"]),
  method: Schema.Literal("session.placement.show"),
  /**
   * True when this Node has an account that can take a Session of the executor
   * and room for it now. A create also needs the Project's account grant.
   */
  ready: Schema.Boolean,
  /** Why the Node would refuse, in the words it refuses with; present when not ready, absent when ready. */
  reason: Schema.optional(Schema.String.check(Schema.isBetweenLength(1, 2048))),
  /** What `reason` says, as fields a client matches on; present when not ready, absent when ready. */
  refusal: Schema.optional(placementRefusalEffectSchema),
}).check(
  Schema.makeFilter(
    (value) =>
      value.ready === (value.reason === undefined) &&
      value.ready === (value.refusal === undefined),
    {
      expected:
        "a reason and a refusal when, and only when, the Node is not ready",
    },
  ),
);

export const sessionPlacementShowRequestEffectSchema = Schema.Struct({
  method: Schema.Literal("session.placement.show"),
  parameters: sessionPlacementShowParametersEffectSchema,
});
