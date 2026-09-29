import * as Schema from "effect/Schema";

import { aggregateRevisionEffectSchema } from "../aggregate/revision-effect-schema.js";
import { protocolIdentifierEffectSchema } from "../envelope/envelope-effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/runtime-schema.js";
import { makeEffectRuntimeSchema } from "../runtime-schema/runtime-schema-effect.js";

import { agentDefinitionReferenceEffectSchema } from "./reference-effect-schema.js";

// Denial evidence, not a grant or an input accepted by a public operation.
// A positive variant requires Node-owned issuance and a reviewed worker adapter.
export const agentPermissionPreflightSchema = makeEffectRuntimeSchema(
  Schema.Struct({
    definitionRef: agentDefinitionReferenceEffectSchema,
    grantedOperationIds: Schema.Array(Schema.Never),
    reason: Schema.Literal("explicit_agent_grant_unavailable"),
    schemaVersion: Schema.Literal("maia.agent-permission-preflight/v1"),
    sessionId: protocolIdentifierEffectSchema,
    sessionRevision: aggregateRevisionEffectSchema,
    status: Schema.Literal("denied"),
    workspaceId: protocolIdentifierEffectSchema,
    workspaceRevision: aggregateRevisionEffectSchema,
  }),
);
export type AgentPermissionPreflight = InferRuntimeSchema<
  typeof agentPermissionPreflightSchema
>;
