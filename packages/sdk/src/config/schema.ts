import { Effect } from "effect";
import * as JsonSchema from "effect/JsonSchema";
import * as Schema from "effect/Schema";

import { normalizePanelOrigin, PANEL_ORIGIN_PATTERN } from "./panel-origin.js";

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

/** An absolute POSIX path, a Windows drive path or a UNC path. */
const ABSOLUTE_PATH_PATTERN = /^(?:\/|[A-Za-z]:[\\/]|\\\\)/u;

const runtimeRoot = Schema.String.check(
  Schema.isBetweenLength(1, 4096),
  Schema.isPattern(ABSOLUTE_PATH_PATTERN),
).pipe(
  Schema.annotate({
    description:
      "An absolute folder that holds all of this profile's Node files: database, observability, socket, lock and token, under `<root>/<hash>/`. The Node fails at start, naming this key, when the socket path would be too long. Unset: the platform folders.",
  }),
);

const SESSION_CAP_MAXIMUM = 64;

const sessionCap = (fallback: number, description: string) =>
  Schema.Int.check(
    Schema.isBetween({ maximum: SESSION_CAP_MAXIMUM, minimum: 1 }),
  ).pipe(
    Schema.annotate({ default: fallback, description }),
    Schema.withDecodingDefaultTypeKey(Effect.succeed(fallback)),
  );

const percent = (fallback: number, description: string) =>
  Schema.Finite.check(Schema.isBetween({ maximum: 100, minimum: 0 })).pipe(
    Schema.annotate({ default: fallback, description }),
    Schema.withDecodingDefaultTypeKey(Effect.succeed(fallback)),
  );

const flag = (fallback: boolean, description: string) =>
  Schema.Boolean.pipe(
    Schema.annotate({ default: fallback, description }),
    Schema.withDecodingDefaultTypeKey(Effect.succeed(fallback)),
  );

/** The ports a Session may lease: from 1024, to 65535, and at most 4096 of them. */
const PORT_RANGE_PATTERN = /^[0-9]{4,5}-[0-9]{4,5}$/u;
const MIN_LEASE_PORT = 1024;
const MAX_LEASE_PORT = 65_535;
const MAX_LEASE_PORTS = 4096;
const DEFAULT_PORT_RANGE = "41000-41999";

/**
 * The decoder checks the bounds. The published JSON Schema carries the pattern
 * and the length, not the bounds. The bounds check comes first, because a
 * filter with no JSON Schema form, placed last, would drop the key's text and
 * default.
 */
const portRange = Schema.String.check(
  Schema.makeFilter((value: string) => {
    if (!PORT_RANGE_PATTERN.test(value)) return true;
    const [start = 0, end = 0] = value.split("-").map(Number);
    return start >= MIN_LEASE_PORT &&
      end <= MAX_LEASE_PORT &&
      start <= end &&
      end - start < MAX_LEASE_PORTS
      ? true
      : `Expected a range of at most ${String(MAX_LEASE_PORTS)} ports from ${String(MIN_LEASE_PORT)} to ${String(MAX_LEASE_PORT)}`;
  }),
  Schema.isPattern(PORT_RANGE_PATTERN),
  Schema.isBetweenLength(9, 11),
).pipe(
  Schema.annotate({
    default: DEFAULT_PORT_RANGE,
    description:
      "The ports the Node leases to Sessions, as `<start>-<end>`: from 1024 to 65535, at most 4096 ports.",
  }),
  Schema.withDecodingDefaultTypeKey(Effect.succeed(DEFAULT_PORT_RANGE)),
);

/**
 * The most bytes of all the files of one turn together, and the media types a
 * turn may carry: the protocol's `MAX_TURN_ATTACHMENT_BYTES` and
 * `TURN_ATTACHMENT_MEDIA_TYPES`, which a Node test keeps equal to these.
 */
const TURN_ATTACHMENT_MAXIMUM_BYTES = 524_288;
const DEFAULT_TURN_ATTACHMENT_TYPES =
  "image/gif,image/jpeg,image/png,image/svg+xml,image/webp,text/html";
const TURN_ATTACHMENT_TYPE = String.raw`(?:image\/(?:gif|jpeg|png|svg\+xml|webp)|text\/html)`;
/** A comma list, as the TOML reader has no list: at least one listed type, each one a known type. */
const TURN_ATTACHMENT_TYPES_PATTERN = new RegExp(
  `^ *${TURN_ATTACHMENT_TYPE}(?: *, *${TURN_ATTACHMENT_TYPE})* *$`,
  "u",
);

const turnAttachmentTypes = Schema.String.check(
  Schema.isBetweenLength(1, 256),
  Schema.isPattern(TURN_ATTACHMENT_TYPES_PATTERN),
).pipe(
  Schema.annotate({
    default: DEFAULT_TURN_ATTACHMENT_TYPES,
    description:
      "The media types a turn may carry as attachments, as a comma list of `image/gif`, `image/jpeg`, `image/png`, `image/svg+xml`, `image/webp` and `text/html`.",
  }),
  Schema.withDecodingDefaultTypeKey(
    Effect.succeed(DEFAULT_TURN_ATTACHMENT_TYPES),
  ),
);

/** `https://` (8), a DNS name (at most 253), `:65535` (6) and a closing `/` (1). */
const MAX_PANEL_ORIGIN_LENGTH = 268;

/**
 * The decoder asks for what a pattern cannot say: a host and port that the URL
 * parser accepts. The filter comes first, so the key keeps its text in the
 * published JSON Schema, which carries the pattern and the length. The
 * shortest origin, `https://x`, is 9 characters. The published schema says
 * `minLength: 5` for it, because the generator counts code points and halves
 * a UTF-16 length bound (`port_range` shows the same); the pattern still needs
 * the host's first character, so both refuse `https://`.
 */
const panelOrigin = Schema.String.check(
  Schema.makeFilter((value: string) =>
    normalizePanelOrigin(value) === undefined
      ? "Expected one https origin, as `https://host` or `https://host:port`, with no user, path, query or fragment"
      : true,
  ),
  Schema.isPattern(PANEL_ORIGIN_PATTERN),
  Schema.isBetweenLength(9, MAX_PANEL_ORIGIN_LENGTH),
).pipe(
  Schema.annotate({
    description:
      "The one extra origin the local web panel admits, for a browser on another machine of your private network behind an HTTPS reverse proxy, as `https://host` or `https://host:port`. The Node matches the request's Host and Origin to it exactly. Unset: the panel admits its own loopback address alone.",
  }),
);

/** A command on the Node's PATH (`my-editor`) or an absolute path to one. */
const EDITOR_COMMAND_PATTERN = /^(?:\/\P{Cc}+|[A-Za-z0-9._+-]+)$/u;
/** Words split on spaces, with `{path}` in one of them; no shell reads them. */
const EDITOR_ARGUMENTS_PATTERN = /^\P{Cc}*\{path\}\P{Cc}*$/u;

const editorCommand = Schema.String.check(
  Schema.isBetweenLength(1, 4096),
  Schema.isPattern(EDITOR_COMMAND_PATTERN),
).pipe(
  Schema.annotate({
    description:
      "Your editor's command, a name on the Node's PATH or an absolute path. `editor.open` lists it first and uses it when no editor is named.",
  }),
);

const editorArguments = Schema.String.check(
  Schema.isBetweenLength(6, 1024),
  Schema.isPattern(EDITOR_ARGUMENTS_PATTERN),
).pipe(
  Schema.annotate({
    description:
      "The words `editor_command` takes, split on spaces with no shell: `{path}` becomes the folder or file and `{line}` the line, as in `--goto {path}:{line}`. Unset: `{path}`.",
  }),
);

const AUTO_RESUME_LIMIT_MAXIMUM = 100;
/** 1 TiB: a size floor above it would never be the lower of the two on a disk a Node keeps its state on. */
const MIN_DISK_FREE_GIB_MAXIMUM = 1024;

const nodeFields = {
  autoResumeLimit: Schema.Int.check(
    Schema.isBetween({ maximum: AUTO_RESUME_LIMIT_MAXIMUM, minimum: 0 }),
  ).pipe(
    Schema.annotate({
      default: 3,
      description:
        "How many times the Node resumes one Session that a hard stop cut, in a rolling hour, from 0 to 100. 0 turns automatic resumes off.",
    }),
    Schema.withDecodingDefaultTypeKey(Effect.succeed(3)),
  ),
  compileCache: flag(
    true,
    "Whether the Node keeps a compile cache in its state folder to start faster. Read before the Node loads, so a change takes effect at the next start.",
  ),
  defaultAccountSessions: sessionCap(
    2,
    "How many Sessions one account may run at once by default, from 1 to 64.",
  ),
  editorArguments: Schema.optionalKey(editorArguments),
  editorCommand: Schema.optionalKey(editorCommand),
  eventRetention: Schema.Literals(["keep", "prune"]).pipe(
    Schema.annotate({
      default: "keep",
      description:
        "`prune` deletes journal events older than 14 days, or the oldest first while the journal passes 64 MiB, and the deletion cannot be undone; `keep` deletes none.",
    }),
    Schema.withDecodingDefaultTypeKey(Effect.succeed("keep" as const)),
  ),
  headlessApprovals: Schema.Literals(["on", "off"]).pipe(
    Schema.annotate({
      default: "on",
      description:
        "`off` turns every approval grant of a coordinator off for this Node (D-199); `on` lets a Project's grant admit its coordinator's answers.",
    }),
    Schema.withDecodingDefaultTypeKey(Effect.succeed("on" as const)),
  ),
  headroomEnabled: flag(
    true,
    "Whether the Node refuses new work when the host's load, disk or memory is short of the five limits below.",
  ),
  hostAuthority: Schema.Literals(["disabled", "enabled"]).pipe(
    Schema.annotate({
      default: "disabled",
      description:
        "`enabled` allows Sessions that run outside the sandbox with the owner's authority (D-198); `disabled` refuses them.",
    }),
    Schema.withDecodingDefaultTypeKey(Effect.succeed("disabled" as const)),
  ),
  maxActiveSessions: sessionCap(
    8,
    "How many Sessions the Node runs at once, from 1 to 64.",
  ),
  maxLoadPerCpu: Schema.Finite.check(
    Schema.isBetween({ maximum: 1000, minimum: 0 }),
  ).pipe(
    Schema.annotate({
      default: 1,
      description:
        "The Node refuses new work above this host load per CPU, from 0 to 1000.",
    }),
    Schema.withDecodingDefaultTypeKey(Effect.succeed(1)),
  ),
  minDiskFreeGib: Schema.Int.check(
    Schema.isBetween({ maximum: MIN_DISK_FREE_GIB_MAXIMUM, minimum: 0 }),
  ).pipe(
    Schema.annotate({
      default: 10,
      description:
        "The Node refuses new work below this many GiB of free disk, from 0 to 1024, when that is the lower of the two floors. 0 turns it off.",
    }),
    Schema.withDecodingDefaultTypeKey(Effect.succeed(10)),
  ),
  minDiskFreePercent: percent(
    10,
    "The Node refuses new work below this percentage of free disk, from 0 to 100, when that is the lower of the two floors.",
  ),
  minMemoryAvailablePercent: percent(
    10,
    "The Node refuses new work below this percentage of available memory, from 0 to 100.",
  ),
  panelOrigin: Schema.optionalKey(panelOrigin),
  portRange,
  secretStore: Schema.optionalKey(
    Schema.Literals(["local", "managed"]).pipe(
      Schema.annotate({
        description:
          "`managed` asks for the platform's secret store (Keychain on macOS, systemd-creds on Linux) for a profile with no Connection; `local` keeps owner-private files. Unset: the profile keeps its own choice.",
      }),
    ),
  ),
  turnAttachmentMaxBytes: Schema.Int.check(
    Schema.isBetween({
      maximum: TURN_ATTACHMENT_MAXIMUM_BYTES,
      minimum: 1,
    }),
  ).pipe(
    Schema.annotate({
      default: TURN_ATTACHMENT_MAXIMUM_BYTES,
      description:
        "The most bytes of all the files of one turn together, from 1 to 524288.",
    }),
    Schema.withDecodingDefaultTypeKey(
      Effect.succeed(TURN_ATTACHMENT_MAXIMUM_BYTES),
    ),
  ),
  turnAttachmentTypes,
  warnMemoryAvailablePercent: percent(
    20,
    "The Node reports a warning, and keeps admitting, below this percentage of available memory, from 0 to 100.",
  ),
};

const nodeTable = Schema.Struct(nodeFields);

/** The `[node]` table as decoded, defaults filled in. */
export type NodeSettings = typeof nodeTable.Type;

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
  node: nodeTable.pipe(
    Schema.encodeKeys({
      autoResumeLimit: "auto_resume_limit",
      compileCache: "compile_cache",
      defaultAccountSessions: "default_account_sessions",
      editorArguments: "editor_arguments",
      editorCommand: "editor_command",
      eventRetention: "event_retention",
      headlessApprovals: "headless_approvals",
      headroomEnabled: "headroom_enabled",
      hostAuthority: "host_authority",
      maxActiveSessions: "max_active_sessions",
      maxLoadPerCpu: "max_load_per_cpu",
      minDiskFreeGib: "min_disk_free_gib",
      minDiskFreePercent: "min_disk_free_percent",
      minMemoryAvailablePercent: "min_memory_available_percent",
      panelOrigin: "panel_origin",
      portRange: "port_range",
      secretStore: "secret_store",
      turnAttachmentMaxBytes: "turn_attachment_max_bytes",
      turnAttachmentTypes: "turn_attachment_types",
      warnMemoryAvailablePercent: "warn_memory_available_percent",
    }),
    Schema.annotateEncoded({
      description: "Settings for the Node's policy and limits.",
    }),
    Schema.withDecodingDefaultKey(Effect.succeed({})),
  ),
  runtime: Schema.Struct({
    profile: Schema.optionalKey(
      Schema.String.check(
        Schema.isBetweenLength(1, 64),
        Schema.isPattern(PROFILE_NAME_PATTERN),
      ).pipe(
        Schema.annotate({
          description: `Deprecated and ignored: nothing reads it. Remove it; \`--profile\` (or \`MAIA_PROFILE\`) picks the profile, \`${DEFAULT_PROFILE}\` when neither is set.`,
        }),
      ),
    ),
    root: Schema.optionalKey(runtimeRoot),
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
