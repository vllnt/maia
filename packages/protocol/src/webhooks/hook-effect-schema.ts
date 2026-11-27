import * as Schema from "effect/Schema";

import { approvalKindEffectSchema } from "../approval/effect-schema.js";
import {
  protocolIdentifierEffectSchema as id,
  recordedAtEffectSchema,
} from "../envelope/effect-schema.js";
import { GOAL_DRIFT_KINDS, GOAL_DRIFT_RULES } from "../goal/effect-schema.js";

export const HOOK_SCHEMA_VERSION = "maia.hook.v1";
export const MAX_HOOK_BODY_BYTES = 8192;

/** The hook events a webhook can subscribe to, each derived from authoritative Node facts. */
export const HOOK_EVENT_KINDS = [
  "admission.refused",
  "approval.requested",
  "approval.resolved",
  "drift.raised",
  "drift.settled",
  "inbox.item.created",
  "inbox.item.settled",
  "node.health.changed",
  "node.started",
  "node.stopping",
  "session.adopted",
  "session.blocked",
  "session.ended",
  "session.idle",
  "session.runtime.failed",
  "session.started",
  "session.turn.completed",
  "session.turn.failed",
  "session.working",
  "update.done",
  "webhook.test",
] as const;

export const hookKindEffectSchema = Schema.Literals(HOOK_EVENT_KINDS);

/** A class code: a short lowercase token and never a message. */
const classCode = Schema.String.check(
  Schema.isBetweenLength(1, 64),
  Schema.isPattern(/^[a-z][a-z0-9_.-]*$/u),
);
const label = (maximum: number) =>
  Schema.String.check(
    Schema.isBetweenLength(1, maximum),
    Schema.isPattern(/^[^\p{Cc}\p{Cs}]*$/u),
  );

/**
 * Every field is optional because each hook event carries its own fields; the
 * Node builds them. Each is an ID, a class code or a bounded state name: the
 * contract test pins this list, so a new field is a reviewed change.
 */
export const hookDataEffectSchema = Schema.Struct({
  adoptedFrom: Schema.optional(id),
  approvalId: Schema.optional(id),
  approvalKind: Schema.optional(approvalKindEffectSchema),
  /** The goal-drift state a `drift.*` event raised or settled, and the rule that holds it (D-353). */
  driftKind: Schema.optional(Schema.Literals(GOAL_DRIFT_KINDS)),
  driftRule: Schema.optional(Schema.Literals(GOAL_DRIFT_RULES)),
  droppedSinceLast: Schema.optional(
    Schema.Number.check(
      Schema.isInt(),
      Schema.isBetween({ maximum: 1_000_000_000, minimum: 1 }),
    ),
  ),
  failureClass: Schema.optional(classCode),
  itemId: Schema.optional(id),
  itemKind: Schema.optional(classCode),
  previousShutdown: Schema.optional(Schema.Literals(["clean", "unclean"])),
  reason: Schema.optional(Schema.Literals(["archived", "stop", "stopped"])),
  reasonClass: Schema.optional(classCode),
  resumed: Schema.optional(Schema.Boolean),
  scope: Schema.optional(classCode),
  to: Schema.optional(label(64)),
  turnId: Schema.optional(id),
  updateId: Schema.optional(id),
});

const hookContextEffectSchema = Schema.Struct({
  labels: Schema.optional(
    Schema.Record(label(32), label(128)).check(Schema.isMaxProperties(8)),
  ),
  node: Schema.optional(id),
  projectId: Schema.optional(id),
  sessionId: Schema.optional(id),
});

/** The fields a kind must carry, so a receiver can act on an ID and a kind without reading anything else. */
const REQUIRED_FIELDS: ReadonlyMap<
  string,
  readonly (keyof typeof hookDataEffectSchema.Type)[]
> = new Map([
  ["approval.requested", ["approvalId", "approvalKind"]],
  ["approval.resolved", ["approvalId", "approvalKind", "to"]],
  ["drift.raised", ["driftKind", "driftRule"]],
  ["drift.settled", ["driftKind", "driftRule"]],
  ["inbox.item.created", ["itemId", "itemKind"]],
  ["inbox.item.settled", ["itemId", "itemKind", "to"]],
  ["node.health.changed", ["scope", "to"]],
]);

/**
 * The kinds with a closed body (D-376): the data holds the fields the kind
 * requires and no other, and the context carries no label, so a goal-drift
 * hook is IDs and kinds alone, with nothing a person set.
 */
const CLOSED_KINDS: ReadonlySet<string> = new Set([
  "drift.raised",
  "drift.settled",
]);

/** The body of one webhook request: IDs, kind, class codes and time, never text a person wrote. */
export const hookBodyEffectSchema = Schema.Struct({
  context: hookContextEffectSchema,
  deliveryId: id,
  event: Schema.Struct({
    data: hookDataEffectSchema,
    id,
    kind: hookKindEffectSchema,
    ts: recordedAtEffectSchema,
  }),
  sample: Schema.Boolean,
  schemaVersion: Schema.Literal(HOOK_SCHEMA_VERSION),
}).check(
  Schema.makeFilter(
    (body) =>
      (REQUIRED_FIELDS.get(body.event.kind) ?? []).every(
        (field) => body.event.data[field] !== undefined,
      ),
    { expected: "the ID and kind fields this hook event carries" },
  ),
  Schema.makeFilter(
    (body) =>
      !CLOSED_KINDS.has(body.event.kind) ||
      (body.context.labels === undefined &&
        Object.keys(body.event.data).length ===
          (REQUIRED_FIELDS.get(body.event.kind) ?? []).length),
    {
      expected: "a goal-drift hook of its state and rule alone, with no label",
    },
  ),
  // A sample is the test event alone. The field bounds already keep the body under the cap; this check guards a later widening.
  Schema.makeFilter(
    (body) =>
      body.sample === (body.event.kind === "webhook.test") &&
      new TextEncoder().encode(JSON.stringify(body)).byteLength <=
        MAX_HOOK_BODY_BYTES,
  ),
);
