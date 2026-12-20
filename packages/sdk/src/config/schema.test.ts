import assert from "node:assert/strict";
import test from "node:test";

import * as JsonSchema from "effect/JsonSchema";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SchemaRepresentation from "effect/SchemaRepresentation";

import {
  maiaConfigJsonSchema,
  maiaConfigSchema,
  STRICT_DECODING,
} from "./schema.js";

const SCHEMA_VERSION = "schema_version";

type Node = {
  readonly additionalProperties?: unknown;
  readonly properties?: Readonly<Record<string, Node>>;
} & Readonly<Record<string, unknown>>;

/** Every key of the JSON Schema by dotted path, with its node. */
const leaves = (node: Node, prefix = ""): readonly [string, Node][] =>
  Object.entries(node.properties ?? {}).flatMap(([key, child]) =>
    child.properties === undefined
      ? [[`${prefix}${key}`, child] as [string, Node]]
      : leaves(child, `${prefix}${key}.`),
  );

const tables = (node: Node): readonly Node[] => [
  node,
  ...Object.values(node.properties ?? {}).flatMap((child) =>
    child.properties === undefined ? [] : tables(child),
  ),
];

/** The keys whose absence means "the agent chooses", so they have no default. */
const UNSET_BY_DEFAULT = new Set([
  "agent.model",
  "agent.thinking",
  "network.ca_file",
  "network.https_proxy",
  "node.editor_arguments",
  "node.editor_command",
  "node.panel_origin",
  "node.secret_store",
  "runtime.profile",
  "runtime.root",
]);

const generated = (): Node => maiaConfigJsonSchema();

void test("every key has a type, a range, and a default unless it is unset by design", () => {
  const keys = leaves(generated());
  assert.deepEqual(
    keys.map(([path]) => path),
    [
      "agent.model",
      "agent.thinking",
      "log.level",
      "network.ca_file",
      "network.https_proxy",
      "node.auto_resume_limit",
      "node.compile_cache",
      "node.default_account_sessions",
      "node.editor_arguments",
      "node.editor_command",
      "node.event_retention",
      "node.headless_approvals",
      "node.headroom_enabled",
      "node.host_authority",
      "node.max_active_sessions",
      "node.max_load_per_cpu",
      "node.min_disk_free_gib",
      "node.min_disk_free_percent",
      "node.min_memory_available_percent",
      "node.panel_origin",
      "node.port_range",
      "node.secret_store",
      "node.turn_attachment_max_bytes",
      "node.turn_attachment_types",
      "node.warn_memory_available_percent",
      "runtime.profile",
      "runtime.root",
      "schema_version",
      "telemetry.enabled",
    ],
  );
  keys.forEach(([path, key]) => {
    assert.ok(typeof key.type === "string", `${path} has no type`);
    const hasRange =
      key.type === "boolean" ||
      key.enum !== undefined ||
      (key.minimum !== undefined && key.maximum !== undefined) ||
      (key.minLength !== undefined && key.maxLength !== undefined);
    assert.ok(hasRange, `${path} has no range`);
    assert.equal(
      "default" in key,
      !UNSET_BY_DEFAULT.has(path),
      `${path} has the wrong default status`,
    );
    assert.ok(typeof key.description === "string", `${path} has no text`);
  });
});

void test("every table of the generated schema refuses an unknown key", () => {
  tables(generated()).forEach((table) => {
    assert.equal(table.additionalProperties, false);
  });
});

void test("the generated JSON Schema is pinned", () => {
  assert.deepEqual(maiaConfigJsonSchema(), {
    additionalProperties: false,
    properties: {
      agent: {
        additionalProperties: false,
        description: "Settings for `maia agent`.",
        properties: {
          model: {
            description:
              "The model `maia agent` starts with. Unset: the agent chooses one.",
            maxLength: 256,
            minLength: 1,
            type: "string",
          },
          thinking: {
            description:
              "The thinking level `maia agent` starts with. Unset: the model's own.",
            enum: ["off", "minimal", "low", "medium", "high", "xhigh"],
            type: "string",
          },
        },
        type: "object",
      },
      log: {
        additionalProperties: false,
        description: "Settings for the Node's and CLI's log.",
        properties: {
          level: {
            default: "info",
            description:
              "The least severe log record the Node and the CLI write: error, warn, info or debug.",
            enum: ["error", "warn", "info", "debug"],
            type: "string",
          },
        },
        type: "object",
      },
      network: {
        additionalProperties: false,
        description: "Settings for the Node's outbound calls.",
        properties: {
          ["ca_file"]: {
            description:
              "A PEM file of extra certificate authorities the Node trusts for its HTTPS calls. `NODE_EXTRA_CA_CERTS` wins. Unset: the built-in authorities only.",
            maxLength: 4096,
            minLength: 1,
            type: "string",
          },
          ["https_proxy"]: {
            description:
              "The proxy the Node's HTTPS calls go through, as `http://host:port`. `HTTPS_PROXY` wins. Unset: no proxy.",
            maxLength: 2048,
            minLength: 4,
            pattern: "^https?:\\/\\/\\S+$",
            type: "string",
          },
        },
        type: "object",
      },
      node: {
        additionalProperties: false,
        description: "Settings for the Node's policy and limits.",
        properties: {
          ["auto_resume_limit"]: {
            default: 3,
            description:
              "How many times the Node resumes one Session that a hard stop cut, in a rolling hour, from 0 to 100. 0 turns automatic resumes off.",
            maximum: 100,
            minimum: 0,
            type: "integer",
          },
          ["compile_cache"]: {
            default: true,
            description:
              "Whether the Node keeps a compile cache in its state folder to start faster. Read before the Node loads, so a change takes effect at the next start.",
            type: "boolean",
          },
          ["default_account_sessions"]: {
            default: 2,
            description:
              "How many Sessions one account may run at once by default, from 1 to 64.",
            maximum: 64,
            minimum: 1,
            type: "integer",
          },
          ["editor_arguments"]: {
            description:
              "The words `editor_command` takes, split on spaces with no shell: `{path}` becomes the folder or file and `{line}` the line, as in `--goto {path}:{line}`. Unset: `{path}`.",
            maxLength: 1024,
            minLength: 3,
            pattern: String.raw`^\P{Cc}*\{path\}\P{Cc}*$`,
            type: "string",
          },
          ["editor_command"]: {
            description:
              "Your editor's command, a name on the Node's PATH or an absolute path. `editor.open` lists it first and uses it when no editor is named.",
            maxLength: 4096,
            minLength: 1,
            pattern: String.raw`^(?:\/\P{Cc}+|[A-Za-z0-9._+-]+)$`,
            type: "string",
          },
          ["event_retention"]: {
            default: "keep",
            description:
              "`prune` deletes journal events older than 14 days, or the oldest first while the journal passes 64 MiB, and the deletion cannot be undone; `keep` deletes none.",
            enum: ["keep", "prune"],
            type: "string",
          },
          ["headless_approvals"]: {
            default: "on",
            description:
              "`off` turns every approval grant of a coordinator off for this Node (D-199); `on` lets a Project's grant admit its coordinator's answers.",
            enum: ["on", "off"],
            type: "string",
          },
          ["headroom_enabled"]: {
            default: true,
            description:
              "Whether the Node refuses new work when the host's load, disk or memory is short of the five limits below.",
            type: "boolean",
          },
          ["host_authority"]: {
            default: "disabled",
            description:
              "`enabled` allows Sessions that run outside the sandbox with the owner's authority (D-198); `disabled` refuses them.",
            enum: ["disabled", "enabled"],
            type: "string",
          },
          ["max_active_sessions"]: {
            default: 8,
            description:
              "How many Sessions the Node runs at once, from 1 to 64.",
            maximum: 64,
            minimum: 1,
            type: "integer",
          },
          ["max_load_per_cpu"]: {
            default: 1,
            description:
              "The Node refuses new work above this host load per CPU, from 0 to 1000.",
            maximum: 1000,
            minimum: 0,
            type: "number",
          },
          ["min_disk_free_gib"]: {
            default: 10,
            description:
              "The Node refuses new work below this many GiB of free disk, from 0 to 1024, when that is the lower of the two floors. 0 turns it off.",
            maximum: 1024,
            minimum: 0,
            type: "integer",
          },
          ["min_disk_free_percent"]: {
            default: 10,
            description:
              "The Node refuses new work below this percentage of free disk, from 0 to 100, when that is the lower of the two floors.",
            maximum: 100,
            minimum: 0,
            type: "number",
          },
          ["min_memory_available_percent"]: {
            default: 10,
            description:
              "The Node refuses new work below this percentage of available memory, from 0 to 100.",
            maximum: 100,
            minimum: 0,
            type: "number",
          },
          ["panel_origin"]: {
            description:
              "The one extra origin the local web panel admits, for a browser on another machine of your private network behind an HTTPS reverse proxy, as `https://host` or `https://host:port`. The Node matches the request's Host and Origin to it exactly. Unset: the panel admits its own loopback address alone.",
            maxLength: 268,
            minLength: 5,
            pattern: "^https:\\/\\/[^/\\\\?#@\\s]+\\/?$",
            type: "string",
          },
          ["port_range"]: {
            default: "41000-41999",
            description:
              "The ports the Node leases to Sessions, as `<start>-<end>`: from 1024 to 65535, at most 4096 ports.",
            maxLength: 11,
            minLength: 5,
            pattern: "^[0-9]{4,5}-[0-9]{4,5}$",
            type: "string",
          },
          ["secret_store"]: {
            description:
              "`managed` asks for the platform's secret store (Keychain on macOS, systemd-creds on Linux) for a profile with no Connection; `local` keeps owner-private files. Unset: the profile keeps its own choice.",
            enum: ["local", "managed"],
            type: "string",
          },
          ["turn_attachment_max_bytes"]: {
            default: 524_288,
            description:
              "The most bytes of all the files of one turn together, from 1 to 524288.",
            maximum: 524_288,
            minimum: 1,
            type: "integer",
          },
          ["turn_attachment_types"]: {
            default:
              "image/gif,image/jpeg,image/png,image/svg+xml,image/webp,text/html",
            description:
              "The media types a turn may carry as attachments, as a comma list of `image/gif`, `image/jpeg`, `image/png`, `image/svg+xml`, `image/webp` and `text/html`.",
            maxLength: 256,
            minLength: 1,
            pattern:
              "^ *(?:image\\/(?:gif|jpeg|png|svg\\+xml|webp)|text\\/html)(?: *, *(?:image\\/(?:gif|jpeg|png|svg\\+xml|webp)|text\\/html))* *$",
            type: "string",
          },
          ["warn_memory_available_percent"]: {
            default: 20,
            description:
              "The Node reports a warning, and keeps admitting, below this percentage of available memory, from 0 to 100.",
            maximum: 100,
            minimum: 0,
            type: "number",
          },
        },
        type: "object",
      },
      runtime: {
        additionalProperties: false,
        description: "Settings for the runtime profile.",
        properties: {
          profile: {
            description:
              "Deprecated and ignored: nothing reads it. Remove it; `--profile` (or `MAIA_PROFILE`) picks the profile, `default` when neither is set.",
            maxLength: 64,
            minLength: 1,
            pattern: "^[A-Za-z0-9][A-Za-z0-9._-]*$",
            type: "string",
          },
          root: {
            description:
              "An absolute folder that holds all of this profile's Node files: database, observability, socket, lock and token, under `<root>/<hash>/`. The Node fails at start, naming this key, when the socket path would be too long. Unset: the platform folders.",
            maxLength: 4096,
            minLength: 1,
            pattern: "^(?:\\/|[A-Za-z]:[\\\\/]|\\\\\\\\)",
            type: "string",
          },
        },
        type: "object",
      },
      [SCHEMA_VERSION]: {
        default: 1,
        description: "The `config.toml` format version; 1 is the only one.",
        maximum: 1,
        minimum: 1,
        type: "integer",
      },
      telemetry: {
        additionalProperties: false,
        description: "Settings for off-machine telemetry.",
        properties: {
          enabled: {
            default: false,
            description:
              "Whether Maia may send usage or diagnostic data off this machine. Maia has no sender today, so this changes nothing yet.",
            type: "boolean",
          },
        },
        type: "object",
      },
    },
    type: "object",
  });
});

void test("the published JSON Schema accepts and refuses what the decoder does", () => {
  const decodes = Schema.decodeUnknownResult(maiaConfigSchema, STRICT_DECODING);
  // The published JSON Schema, imported back as a validator.
  const imported = SchemaRepresentation.fromJsonSchemaDocument(
    JsonSchema.fromSchemaDraft07(maiaConfigJsonSchema()),
    { patterns: "apply" },
  ) as Schema.Codec<unknown>;
  const published = Schema.decodeUnknownResult(imported, STRICT_DECODING);
  const cases: readonly (readonly [unknown, boolean])[] = [
    [{}, true],
    [{ [SCHEMA_VERSION]: 1 }, true],
    [
      { agent: { model: "m", thinking: "xhigh" }, runtime: { profile: "a" } },
      true,
    ],
    [{ [SCHEMA_VERSION]: 2 }, false],
    [{ [SCHEMA_VERSION]: "1" }, false],
    [{ extra: 1 }, false],
    [{ agent: { extra: 1 } }, false],
    [{ agent: { thinking: "max" } }, false],
    [{ agent: { model: "" } }, false],
    [{ agent: { model: "m".repeat(257) } }, false],
    [{ runtime: { profile: "bad name" } }, false],
    [{ runtime: { profile: "p".repeat(65) } }, false],
    [{ runtime: { profile: 5 } }, false],
    [{ runtime: { root: "/srv/maia" } }, true],
    [{ runtime: { root: "C:\\Maia" } }, true],
    [{ runtime: { root: "relative/root" } }, false],
    [{ runtime: { root: "" } }, false],
    [{ runtime: { root: "/".repeat(4097) } }, false],
    [
      {
        log: { level: "debug" },
        network: {
          ["ca_file"]: "/ca.pem",
          ["https_proxy"]: "https://p.example.com",
        },
        telemetry: { enabled: true },
      },
      true,
    ],
    [{ log: { level: "trace" } }, false],
    [{ network: { ["https_proxy"]: "proxy.example.com:3128" } }, false],
    [{ network: { ["ca_file"]: "" } }, false],
    [
      {
        network: { ["https_proxy"]: "http://p.example.com", ["no_proxy"]: "x" },
      },
      false,
    ],
    [{ telemetry: { enabled: "yes" } }, false],
    [
      {
        node: {
          ["compile_cache"]: false,
          ["event_retention"]: "prune",
          ["headless_approvals"]: "off",
          ["host_authority"]: "enabled",
          ["port_range"]: "41000-45095",
          ["secret_store"]: "managed",
        },
      },
      true,
    ],
    [{ node: { ["auto_resume_limit"]: 0 } }, true],
    [{ node: { ["auto_resume_limit"]: 100 } }, true],
    [{ node: { ["auto_resume_limit"]: 101 } }, false],
    [{ node: { ["auto_resume_limit"]: -1 } }, false],
    [{ node: { ["max_active_sessions"]: 64 } }, true],
    [{ node: { ["max_active_sessions"]: 65 } }, false],
    [{ node: { ["max_active_sessions"]: 0 } }, false],
    [{ node: { ["max_active_sessions"]: 1.5 } }, false],
    [{ node: { ["min_disk_free_percent"]: 100.5 } }, false],
    [{ node: { ["min_disk_free_gib"]: 0 } }, true],
    [{ node: { ["min_disk_free_gib"]: 1024 } }, true],
    [{ node: { ["min_disk_free_gib"]: 1025 } }, false],
    [{ node: { ["min_disk_free_gib"]: -1 } }, false],
    [{ node: { ["min_disk_free_gib"]: 10.5 } }, false],
    [{ node: { ["headless_approvals"]: "yes" } }, false],
    [{ node: { ["event_retention"]: "delete" } }, false],
    [{ node: { ["secret_store"]: "keychain" } }, false],
    [{ node: { ["editor_command"]: "my-editor" } }, true],
    [{ node: { ["editor_command"]: "/opt/My Editor/bin/edit" } }, true],
    [{ node: { ["editor_command"]: "my editor" } }, false],
    [{ node: { ["editor_command"]: "bin/edit" } }, false],
    [{ node: { ["editor_command"]: "" } }, false],
    [{ node: { ["editor_arguments"]: "--goto {path}:{line}" } }, true],
    [{ node: { ["editor_arguments"]: "--goto {line}" } }, false],
    [{ node: { ["editor_arguments"]: "{path}\n--x" } }, false],
    [{ node: { ["panel_origin"]: "https://panel.example.internal" } }, true],
    [
      { node: { ["panel_origin"]: "https://panel.example.internal:8443/" } },
      true,
    ],
    [{ node: { ["panel_origin"]: "http://panel.example.internal" } }, false],
    [{ node: { ["panel_origin"]: "panel.example.internal" } }, false],
    [{ node: { ["panel_origin"]: "https://panel.example.internal/x" } }, false],
    [
      { node: { ["panel_origin"]: "https://panel.example.internal?x=1" } },
      false,
    ],
    [{ node: { ["panel_origin"]: "https://panel.example.internal#x" } }, false],
    [
      { node: { ["panel_origin"]: "https://owner@panel.example.internal" } },
      false,
    ],
    [{ node: { ["panel_origin"]: "" } }, false],
    // The shortest origin (9 characters) passes, and `https://` (8) fails, in
    // the decoder and in the schema, whose `minLength` is the generator's 5.
    [{ node: { ["panel_origin"]: "https://x" } }, true],
    [{ node: { ["panel_origin"]: "https://" } }, false],
    [{ node: { ["port_range"]: "4100-4200" } }, true],
    [{ node: { ["port_range"]: "41000" } }, false],
    [{ node: { ["turn_attachment_max_bytes"]: 524_288 } }, true],
    [{ node: { ["turn_attachment_max_bytes"]: 524_289 } }, false],
    [{ node: { ["turn_attachment_max_bytes"]: 0 } }, false],
    [{ node: { ["turn_attachment_types"]: "image/png,image/gif" } }, true],
    [{ node: { ["turn_attachment_types"]: "image/svg+xml,text/html" } }, true],
    [{ node: { ["turn_attachment_types"]: "image/svg" } }, false],
    [{ node: { ["turn_attachment_types"]: " , " } }, false],
    [{ node: { ["compile_cache"]: "off" } }, false],
    [{ node: { ["headroom"]: true } }, false],
  ];
  cases.forEach(([input, valid]) => {
    assert.equal(
      Result.isSuccess(decodes(input)),
      valid,
      `decoder: ${JSON.stringify(input)}`,
    );
    assert.equal(
      Result.isSuccess(published(input)),
      valid,
      `schema: ${JSON.stringify(input)}`,
    );
  });
});
