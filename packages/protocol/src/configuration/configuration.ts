import * as Schema from "effect/Schema";

import { EXECUTOR_IDS } from "../executor/index.js";
import {
  inputSchemaFor,
  makeEffectRuntimeSchema,
} from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

const MAX_CONFIG_CAPABILITIES = 64;
const MAX_CONFIG_COLLECTION_ITEMS = 128;
const MAX_CONFIG_CONNECTIONS = 64;

export const MAIA_CONFIG_SCHEMA_ID =
  "https://schemas.maia.dev/config/v1alpha1.json" as const;
export const MAIA_CONFIG_VERSION = "maia.config/v1alpha1" as const;

const maiaConfigVersionEffectSchema = Schema.Literal(MAIA_CONFIG_VERSION);

export const maiaConfigVersionSchema = makeEffectRuntimeSchema(
  maiaConfigVersionEffectSchema,
);

export type MaiaConfigVersion = InferRuntimeSchema<
  typeof maiaConfigVersionSchema
>;

const configProfileNameEffectSchema = Schema.String.check(
  Schema.isBetweenLength(1, 64),
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._-]*$/u),
);

export const configProfileNameSchema = makeEffectRuntimeSchema(
  configProfileNameEffectSchema,
);

const CONFIG_IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]*$/u;

const configIdentifierEffectSchema = Schema.String.check(
  Schema.isBetweenLength(1, 128),
  Schema.isPattern(CONFIG_IDENTIFIER_PATTERN),
);

export const configIdentifierSchema = makeEffectRuntimeSchema(
  configIdentifierEffectSchema,
);

const configRecordKeyCheck = Schema.makeFilter<
  Readonly<Record<string, unknown>>
>(
  (record) =>
    Object.keys(record).flatMap((key): Schema.FilterIssue[] =>
      configIdentifierSchema.safeParse(key).success
        ? []
        : [
            {
              issue: "Invalid configuration identifier.",
              path: [key],
            },
          ],
    ),
  {
    expected: "configuration identifier keys",
    toJsonSchema: () => ({
      propertyNames: {
        maxLength: 128,
        minLength: 1,
        pattern: CONFIG_IDENTIFIER_PATTERN.source,
        type: "string",
      },
    }),
  },
);

const configIncludePathEffectSchema = Schema.String.check(
  Schema.isBetweenLength(1, 256),
  Schema.isPattern(
    /^(?![A-Za-z][A-Za-z0-9+.-]*:)(?![/\\])(?!.*(?:^|[/\\])\.\.(?:[/\\]|$))[A-Za-z0-9._/-]+\.jsonc$/u,
  ),
);

export const configIncludePathSchema = makeEffectRuntimeSchema(
  configIncludePathEffectSchema,
);

const secretReferenceEffectSchema = Schema.Struct({
  $secret: Schema.String.check(
    Schema.isBetweenLength(1, 256),
    Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._/-]*$/u),
  ),
});

export const secretReferenceSchema = makeEffectRuntimeSchema(
  secretReferenceEffectSchema,
);

export type SecretReference = InferRuntimeSchema<typeof secretReferenceSchema>;

const runtimePreferenceEffectSchema = Schema.Struct({
  adapter: Schema.optional(configIdentifierEffectSchema),
  model: Schema.optional(Schema.String.check(Schema.isBetweenLength(1, 256))),
  profile: Schema.optional(configProfileNameEffectSchema),
});

const boundedIdentifiersEffectSchema = Schema.Array(
  configIdentifierEffectSchema,
).check(Schema.isMaxLength(MAX_CONFIG_COLLECTION_ITEMS));

const capabilityRequestEffectSchema = Schema.Struct({
  actions: boundedIdentifiersEffectSchema,
  resource: Schema.String.check(Schema.isBetweenLength(1, 512)),
});

const runtimePreferencesEffectSchema = Schema.Struct({
  acp: Schema.optional(runtimePreferenceEffectSchema),
  codex: Schema.optional(runtimePreferenceEffectSchema),
  default: Schema.optional(configIdentifierEffectSchema),
  pi: Schema.optional(runtimePreferenceEffectSchema),
  profiles: Schema.optional(
    Schema.Record(Schema.String, runtimePreferenceEffectSchema).check(
      configRecordKeyCheck,
      Schema.makeFilter(
        (profiles) =>
          Object.keys(profiles).length <= MAX_CONFIG_COLLECTION_ITEMS,
        {
          expected: "at most 128 runtime profiles",
          toJsonSchema: () => ({ maxProperties: MAX_CONFIG_COLLECTION_ITEMS }),
        },
      ),
    ),
  ),
});

const requestsEffectSchema = Schema.Struct({
  capabilities: Schema.optional(
    Schema.Array(capabilityRequestEffectSchema).check(
      Schema.isMaxLength(MAX_CONFIG_CAPABILITIES),
    ),
  ),
  plugins: Schema.optional(boundedIdentifiersEffectSchema),
  runtime: Schema.optional(configIdentifierEffectSchema),
  skills: Schema.optional(boundedIdentifiersEffectSchema),
  tools: Schema.optional(boundedIdentifiersEffectSchema),
});

const urlStringEffectSchema = Schema.Trim.check(
  Schema.isMaxLength(2048),
  Schema.makeFilter(
    (value) => {
      try {
        new URL(value);
        return true;
      } catch {
        return false;
      }
    },
    {
      expected: "a URL",
      toJsonSchema: () => ({ format: "uri" }),
    },
  ),
);

const connectionEffectSchema = Schema.Struct({
  credential: Schema.optional(secretReferenceEffectSchema),
  endpoint: urlStringEffectSchema,
});

const connectionsEffectSchema = Schema.Record(
  Schema.String,
  connectionEffectSchema,
).check(
  configRecordKeyCheck,
  Schema.makeFilter(
    (connections) => Object.keys(connections).length <= MAX_CONFIG_CONNECTIONS,
    {
      expected: "at most 64 connections",
      toJsonSchema: () => ({ maxProperties: MAX_CONFIG_CONNECTIONS }),
    },
  ),
);

const maiaConfigDocumentEffectSchema = Schema.Struct({
  $schema: Schema.Literal(MAIA_CONFIG_SCHEMA_ID),
  activeProfile: Schema.optional(configProfileNameEffectSchema),
  connections: Schema.optional(connectionsEffectSchema),
  include: Schema.optional(
    Schema.Array(configIncludePathEffectSchema).check(
      Schema.isMaxLength(MAX_CONFIG_COLLECTION_ITEMS),
    ),
  ),
  requests: Schema.optional(requestsEffectSchema),
  runtimes: Schema.optional(runtimePreferencesEffectSchema),
});

export const maiaConfigDocumentSchema = makeEffectRuntimeSchema(
  maiaConfigDocumentEffectSchema,
);

/** The draft-07 JSON Schema of the configuration document. */
export const maiaConfigJsonSchema = (): Readonly<Record<string, unknown>> =>
  inputSchemaFor(maiaConfigDocumentEffectSchema);

export type MaiaConfigDocument = InferRuntimeSchema<
  typeof maiaConfigDocumentSchema
>;

export const DEFAULT_MAIA_CONFIG: MaiaConfigDocument = {
  $schema: MAIA_CONFIG_SCHEMA_ID,
  runtimes: { default: EXECUTOR_IDS.pi },
};
