import * as Schema from "effect/Schema";

import { protocolIdentifierEffectSchema as id } from "../envelope/effect-schema.js";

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
