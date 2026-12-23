import * as Schema from "effect/Schema";

import { protocolIdentifierEffectSchema as id } from "../../envelope/effect-schema.js";

/** What a Session is doing, as a person or an agent would say it. */
export const sessionActivityEffectSchema = Schema.Literals([
  "stopped",
  "waiting_approval",
  "working",
  "idle",
]);

/**
 * The payload of `session.activity.changed`. `approvalId` names the front
 * pending approval and is present when `to` is `waiting_approval` and absent otherwise.
 * `from` is null for a Session's first announcement.
 */
export const sessionActivityChangedEffectSchema = Schema.Struct({
  approvalId: Schema.optional(id),
  from: Schema.NullOr(sessionActivityEffectSchema),
  to: sessionActivityEffectSchema,
}).check(
  Schema.makeFilter(
    (payload) =>
      (payload.to === "waiting_approval") ===
      (payload.approvalId !== undefined),
  ),
  Schema.makeFilter(
    (payload) =>
      payload.from !== payload.to || payload.to === "waiting_approval",
  ),
);

/**
 * What a Session is doing, in the words a person or a bot acts on. `question`
 * and `approval` name a prompt that waits for an answer; `done` is an idle
 * Session whose latest turn completed, `error` one whose latest turn failed or
 * whose runtime failed. `compacting` and `rate_limited` come from a harness's
 * own signal for the running turn. `unknown` stands for a stored value this
 * version does not recognize, or a harness signal it cannot read.
 */
export const sessionStatusEffectSchema = Schema.Literals([
  "starting",
  "working",
  "compacting",
  "rate_limited",
  "idle",
  "question",
  "approval",
  "error",
  "done",
  "ended",
  "waiting",
  "unknown",
]);

/**
 * The payload of `session.status.changed`. `approvalId` names the approval that
 * holds a waiting Session and goes with `to` of `question` or `approval`; every
 * other status carries none. The event carries identifiers alone: the prompt's
 * text and options stay in the approval, which `session show` and `approval
 * show` return to a reader who may read it. `from` is null for a Session's
 * first announcement.
 */
export const sessionStatusChangedEffectSchema = Schema.Struct({
  approvalId: Schema.optional(id),
  from: Schema.NullOr(sessionStatusEffectSchema),
  to: sessionStatusEffectSchema,
}).check(
  Schema.makeFilter(
    (payload) =>
      (payload.to === "question" || payload.to === "approval") ===
      (payload.approvalId !== undefined),
    { expected: "an approval ID with a question or approval status" },
  ),
  Schema.makeFilter(
    (payload) =>
      payload.from !== payload.to ||
      payload.to === "question" ||
      payload.to === "approval",
    { expected: "a change of status or of prompt" },
  ),
);
