import * as Schema from "effect/Schema";

import { protocolIdentifierEffectSchema } from "../../envelope/effect-schema.js";
import { sessionExecutorEffectSchema } from "../effect-schema.js";

/**
 * Whose defaults: the Project `projectId` names, or the Project of the
 * Workspace `workspaceId` names. One of the two, never both. A client finds
 * the Project of its folder with `reference.resolve` first.
 */
export const sessionDefaultsShowParametersEffectSchema = Schema.Union([
  Schema.Struct({ projectId: protocolIdentifierEffectSchema }),
  Schema.Struct({ workspaceId: protocolIdentifierEffectSchema }),
]);

/**
 * What a create that names no harness, account, Agent or definition takes
 * (UXF-8-r1): the person's last-used harness, account, model and effort in
 * the Project. `executor` is absent before the person's first executor
 * Session there; a create then runs as it does without a default.
 */
export const sessionDefaultsShowResultEffectSchema = Schema.Struct({
  executor: Schema.optional(sessionExecutorEffectSchema),
  method: Schema.Literal("session.defaults.show"),
  projectId: protocolIdentifierEffectSchema,
});

export const sessionDefaultsShowRequestEffectSchema = Schema.Struct({
  method: Schema.Literal("session.defaults.show"),
  parameters: sessionDefaultsShowParametersEffectSchema,
});
