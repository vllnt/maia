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
      "runtime.profile",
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
      runtime: {
        additionalProperties: false,
        description: "Settings for the runtime profile.",
        properties: {
          profile: {
            default: "default",
            description: "The runtime profile a Node and its clients use.",
            maxLength: 64,
            minLength: 1,
            pattern: "^[A-Za-z0-9][A-Za-z0-9._-]*$",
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
