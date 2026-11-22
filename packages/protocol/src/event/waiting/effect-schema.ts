import * as Schema from "effect/Schema";

import { approvalKindEffectSchema } from "../../approval/effect-schema.js";
import {
  aggregateRevisionEffectSchema,
  protocolIdentifierEffectSchema as id,
} from "../../envelope/effect-schema.js";
import { interactionLifecycleStatusEffectSchema } from "../../interaction/effect-schema.js";

/**
 * `approval.requested`: a worker holds a request open for a person. The
 * payload names the approval, its kind and where it waits, and never the
 * command, patch, tool call or question a person reads: `approval.show`
 * returns that to a reader who may see it.
 */
export const approvalRequestedEffectSchema = Schema.Struct({
  approvalId: id,
  kind: approvalKindEffectSchema,
  sessionId: id,
  status: Schema.Literal("pending"),
  turnId: id,
});

/**
 * `approval.resolved`: a person decided or answered the request, or it ended
 * by cancel or expiry. `actorId` is the person who decided, or `node` for an
 * expiry or a stop. The decision's reason and a question's answer stay in the
 * approval.
 */
export const approvalResolvedEffectSchema = Schema.Struct({
  actorId: id,
  approvalId: id,
  guardRevision: Schema.optional(aggregateRevisionEffectSchema),
  kind: approvalKindEffectSchema,
  sessionId: id,
  status: Schema.Literals([
    "answered",
    "approved",
    "cancelled",
    "denied",
    "expired",
  ]),
  turnId: id,
});

/**
 * `interaction.created`, `interaction.answered` and `interaction.cancelled`:
 * a question waits for a person, or stops waiting. The payload names the
 * interaction and where it belongs; the question and the answer stay in the
 * interaction.
 */
export const interactionChangedEffectSchema = Schema.Struct({
  interactionId: id,
  lifecycleStatus: interactionLifecycleStatusEffectSchema,
  projectId: id,
  sessionId: id,
});
