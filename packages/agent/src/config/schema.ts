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

const LOG_LEVELS = ["error", "warn", "info", "debug"] as const;

const DEFAULT_LOG_LEVEL: (typeof LOG_LEVELS)[number] = "info";

const proxyUrl = Schema.String.check(
  Schema.isBetweenLength(8, 2048),
  Schema.isPattern(/^https?:\/\/\S+$/u),
).pipe(
  Schema.annotate({
    description:
      "The proxy the Node's HTTPS calls go through, as `http://host:port`. `HTTPS_PROXY` wins. Unset: no proxy.",
  }),
);

const caFile = Schema.String.check(Schema.isBetweenLength(1, 4096)).pipe(
  Schema.annotate({
    description:
      "A PEM file of extra certificate authorities the Node trusts for its HTTPS calls. `NODE_EXTRA_CA_CERTS` wins. Unset: the built-in authorities only.",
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
  log: Schema.Struct({
    level: Schema.Literals(LOG_LEVELS).pipe(
      Schema.annotate({
        default: DEFAULT_LOG_LEVEL,
        description:
          "The least severe log record the Node and the CLI write: error, warn, info or debug.",
      }),
      Schema.withDecodingDefaultTypeKey(Effect.succeed(DEFAULT_LOG_LEVEL)),
    ),
  }).pipe(
    Schema.annotate({ description: "Settings for the Node's and CLI's log." }),
    Schema.withDecodingDefaultKey(Effect.succeed({})),
  ),
  network: Schema.Struct({
    caFile: Schema.optionalKey(caFile),
    httpsProxy: Schema.optionalKey(proxyUrl),
  }).pipe(
    Schema.encodeKeys({ caFile: "ca_file", httpsProxy: "https_proxy" }),
    Schema.annotateEncoded({
      description: "Settings for the Node's outbound calls.",
    }),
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
  telemetry: Schema.Struct({
    enabled: Schema.Boolean.pipe(
      Schema.annotate({
        default: false,
        description:
          "Whether Maia may send usage or diagnostic data off this machine. Maia has no sender today, so this changes nothing yet.",
      }),
      Schema.withDecodingDefaultTypeKey(Effect.succeed(false)),
    ),
  }).pipe(
    Schema.annotate({ description: "Settings for off-machine telemetry." }),
    Schema.withDecodingDefaultKey(Effect.succeed({})),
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
