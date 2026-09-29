import * as Schema from "effect/Schema";

import { LOCAL_NODE_REQUEST_METHODS } from "../local-node/methods.js";
import type { InferRuntimeSchema } from "../runtime-schema/runtime-schema.js";
import { makeEffectRuntimeSchema } from "../runtime-schema/runtime-schema-effect.js";

import { agentDefinitionReferenceEffectSchema } from "./reference-effect-schema.js";

export {
  AGENT_REQUEST_OPERATION_IDS,
  LOCAL_NODE_METHOD_EXPOSURE,
} from "../local-node/methods.js";
export {
  type AgentPermissionPreflight,
  agentPermissionPreflightSchema,
} from "./permission-preflight.js";
export {
  type AgentWorkerOperationRequest,
  agentWorkerOperationRequestSchema,
  type AgentWorkerOperationResponse,
  agentWorkerOperationResponseSchema,
} from "./worker-operation.js";

export const AGENT_DEFINITION_SCHEMA_VERSION = "maia.agent-definition/v1";

const logicalKey = Schema.String.check(
  Schema.isLengthBetween(1, 128),
  Schema.isPattern(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/u),
);
const version = Schema.String.check(
  Schema.isLengthBetween(1, 128),
  Schema.isPattern(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/u),
);
const boundedText = (maximum: number) =>
  Schema.String.check(
    Schema.isLengthBetween(1, maximum),
    Schema.isPattern(/^[^\0]*$/u),
    Schema.makeFilter(
      (value) =>
        value.trim().length > 0 &&
        new TextEncoder().encode(value).byteLength <= maximum,
    ),
  );
const reference = agentDefinitionReferenceEffectSchema;
const definition = Schema.Struct({
  key: logicalKey,
  name: boundedText(128),
  prompt: boundedText(16_384),
  provenance: Schema.Struct({
    kind: Schema.Literals(["distribution", "user"]),
    source: reference,
  }),
  requestedOperationIds: Schema.Array(
    Schema.Literals(LOCAL_NODE_REQUEST_METHODS),
  ).check(
    Schema.isMaxLength(32),
    Schema.makeFilter((values) => new Set(values).size === values.length),
  ),
  schemaVersion: Schema.Literal(AGENT_DEFINITION_SCHEMA_VERSION),
  skillRefs: Schema.Array(reference).check(
    Schema.isMaxLength(32),
    Schema.makeFilter(
      (values) =>
        new Set(values.map((value) => value.key)).size === values.length,
    ),
  ),
  version,
});

export const agentDefinitionReferenceSchema =
  makeEffectRuntimeSchema(reference);
export type AgentDefinitionReference = InferRuntimeSchema<
  typeof agentDefinitionReferenceSchema
>;
export const agentDefinitionSchema = makeEffectRuntimeSchema(definition);
export type AgentDefinition = InferRuntimeSchema<typeof agentDefinitionSchema>;

export const agentDefinitionSnapshotSchema = makeEffectRuntimeSchema(
  Schema.Struct({ definition, reference }).check(
    Schema.makeFilter(
      (value) =>
        value.reference.key === value.definition.key &&
        value.reference.version === value.definition.version,
    ),
  ),
);
export type AgentDefinitionSnapshot = InferRuntimeSchema<
  typeof agentDefinitionSnapshotSchema
>;

// Canonical JSON sorts object keys and preserves array order and string bytes.
// The Node resolver must hash these UTF-8 bytes and verify the reference digest.
export const encodeAgentDefinition = (input: AgentDefinition): string => {
  const parsed = agentDefinitionSchema.parse(input);
  return JSON.stringify(parsed, (_key, value: unknown) => {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      return value;
    }
    const object = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(object)
        .sort()
        .map((key) => [key, object[key]]),
    );
  });
};
