import { Effect } from "effect";
import * as JsonSchema from "effect/JsonSchema";
import * as Schema from "effect/Schema";

/**
 * The one definition of `config.toml`: its decoder, its types and its JSON
 * Schema all come from `maiaConfigSchema`. Every key has a type and a range,
 * and a default unless an absent key means "the agent chooses". A new table
 * is one more field here, with the key that reads it.
 */

/** Strict: an unknown key or table fails, and the decoder lists every problem. */
export const STRICT_DECODING = {
  errors: "all",
  onExcessProperty: "error",
} as const;

/** The profile naming rule of the Node and the CLI: 1 to 64 ASCII characters. */
const PROFILE_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;

const DEFAULT_PROFILE = "default";

const THINKING_LEVELS = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
] as const;

const modelName = Schema.String.check(Schema.isBetweenLength(1, 256)).pipe(
  Schema.annotate({
    description:
      "The model `maia agent` starts with. Unset: the agent chooses one.",
  }),
);

const thinkingLevel = Schema.Literals(THINKING_LEVELS).pipe(
  Schema.annotate({
    description:
      "The thinking level `maia agent` starts with. Unset: the model's own.",
  }),
);

export const maiaConfigSchema = Schema.Struct({
  agent: Schema.Struct({
    model: Schema.optionalKey(modelName),
    thinking: Schema.optionalKey(thinkingLevel),
  }).pipe(
    Schema.annotate({ description: "Settings for `maia agent`." }),
    Schema.withDecodingDefaultKey(Effect.succeed({})),
  ),
  runtime: Schema.Struct({
    profile: Schema.String.check(
      Schema.isBetweenLength(1, 64),
      Schema.isPattern(PROFILE_NAME_PATTERN),
    ).pipe(
      Schema.annotate({
        default: DEFAULT_PROFILE,
        description: "The runtime profile a Node and its clients use.",
      }),
      Schema.withDecodingDefaultTypeKey(Effect.succeed(DEFAULT_PROFILE)),
    ),
  }).pipe(
    Schema.annotate({ description: "Settings for the runtime profile." }),
    Schema.withDecodingDefaultKey(Effect.succeed({})),
  ),
  schemaVersion: Schema.Int.check(
    Schema.isBetween({ maximum: 1, minimum: 1 }),
  ).pipe(
    Schema.annotate({
      default: 1,
      description: "The `config.toml` format version; 1 is the only one.",
    }),
    Schema.withDecodingDefaultTypeKey(Effect.succeed(1)),
  ),
}).pipe(Schema.encodeKeys({ schemaVersion: "schema_version" }));

/** A decoded `config.toml`, defaults filled in. */
export type MaiaConfig = typeof maiaConfigSchema.Type;

/** The draft-07 JSON Schema of `config.toml`, generated from `maiaConfigSchema`. */
export const maiaConfigJsonSchema = (): Readonly<Record<string, unknown>> => {
  const document = JsonSchema.toDocumentDraft07(
    Schema.toJsonSchemaDocument(maiaConfigSchema, {
      onExcessProperty: STRICT_DECODING.onExcessProperty,
    }),
  );
  return {
    ...document.schema,
    ...(Object.keys(document.definitions).length === 0
      ? {}
      : { definitions: document.definitions }),
  };
};
