import * as Schema from "effect/Schema";

import { protocolIdentifierEffectSchema } from "../envelope/envelope-effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/runtime-schema.js";
import { makeEffectRuntimeSchema } from "../runtime-schema/runtime-schema-effect.js";
import { sessionShowResultEffectSchema } from "../session/effect-schema.js";

// Private worker receiver candidate: identity and target come from its owner,
// never from a model-authored request. Reject generic operation envelopes.
export const agentWorkerOperationRequestSchema = makeEffectRuntimeSchema(
  Schema.Struct({
    method: Schema.Literal("session.show"),
    requestId: protocolIdentifierEffectSchema,
    schemaVersion: Schema.Literal("maia.agent-worker-operation/v1"),
  }),
);
export type AgentWorkerOperationRequest = InferRuntimeSchema<
  typeof agentWorkerOperationRequestSchema
>;
export const agentWorkerOperationResponseSchema = makeEffectRuntimeSchema(
  Schema.Struct({
    requestId: protocolIdentifierEffectSchema,
    result: sessionShowResultEffectSchema,
    schemaVersion: Schema.Literal("maia.agent-worker-operation/v1"),
  }).check(
    Schema.makeFilter(
      (value) =>
        new TextEncoder().encode(JSON.stringify(value)).byteLength <= 65_536,
    ),
  ),
);
export type AgentWorkerOperationResponse = InferRuntimeSchema<
  typeof agentWorkerOperationResponseSchema
>;
