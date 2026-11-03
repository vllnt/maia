import * as Schema from "effect/Schema";

import { protocolIdentifierEffectSchema as id } from "../envelope/effect-schema.js";

/** A release or Maia version string, as the install records it. */
const versionSchema = Schema.String.check(
  Schema.isBetweenLength(1, 64),
  Schema.isPattern(/^[0-9A-Za-z][0-9A-Za-z._+-]*$/u),
);

/** Why a rollback ran, as a class code and never as host text. */
const rollbackReasonSchema = Schema.Literals([
  "not_ready",
  "session_lost",
  "step_failed",
]);

/** `update.started`: an update began moving a Node between two releases. */
export const updateStartedEffectSchema = Schema.Struct({
  from: versionSchema,
  to: versionSchema,
  updateId: id,
});

/** `update.done`: the update finished and the new release is ready. */
export const updateDoneEffectSchema = Schema.Struct({
  to: versionSchema,
  updateId: id,
});

/** `update.rolled_back`: the new release failed and the host is back on `to`. */
export const updateRolledBackEffectSchema = Schema.Struct({
  from: versionSchema,
  reason: rollbackReasonSchema,
  to: versionSchema,
  updateId: id,
});
