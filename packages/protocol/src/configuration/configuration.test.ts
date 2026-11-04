import * as JsonSchema from "effect/JsonSchema";
import * as Schema from "effect/Schema";
import * as SchemaRepresentation from "effect/SchemaRepresentation";
import { describe, expect, it } from "vitest";

import {
  DEFAULT_MAIA_CONFIG,
  MAIA_CONFIG_SCHEMA_ID,
  MAIA_CONFIG_VERSION,
  maiaConfigDocumentSchema,
  maiaConfigJsonSchema,
  maiaConfigVersionSchema,
} from "./configuration.js";

const document = (key: "connections" | "profiles", size: number) => {
  const entries = Array.from({ length: size }, (_unused, index) => [
    `item${String(index)}`,
    key === "connections" ? { endpoint: "https://example.com" } : {},
  ]);
  return key === "connections"
    ? {
        $schema: MAIA_CONFIG_SCHEMA_ID,
        connections: Object.fromEntries(entries),
      }
    : {
        $schema: MAIA_CONFIG_SCHEMA_ID,
        runtimes: { profiles: Object.fromEntries(entries) },
      };
};

describe("Maia configuration protocol", () => {
  it("owns the resolved configuration version as a runtime contract", () => {
    expect(maiaConfigVersionSchema.parse(MAIA_CONFIG_VERSION)).toBe(
      "maia.config/v1alpha1",
    );
  });

  it("defaults to the supported Pi runtime identifier", () => {
    expect(maiaConfigDocumentSchema.parse(DEFAULT_MAIA_CONFIG)).toEqual(
      DEFAULT_MAIA_CONFIG,
    );
    expect(DEFAULT_MAIA_CONFIG.runtimes?.default).toBe("pi");
  });

  it("accepts bounded runtime requests and opaque secret references", () => {
    expect(
      maiaConfigDocumentSchema.parse({
        $schema: MAIA_CONFIG_SCHEMA_ID,
        connections: {
          issues: {
            credential: { $secret: "connections/issues" },
            endpoint: "https://issues.example.test/api",
          },
        },
        requests: {
          capabilities: [{ actions: ["read"], resource: "project" }],
          runtime: "pi-rpc",
        },
        runtimes: { default: "codex-app-server" },
      }),
    ).toBeDefined();
  });

  it.each([
    { $schema: MAIA_CONFIG_SCHEMA_ID, token: "plaintext" },
    {
      $schema: MAIA_CONFIG_SCHEMA_ID,
      connections: { issues: { endpoint: "not-a-url" } },
    },
    { $schema: MAIA_CONFIG_SCHEMA_ID, include: ["../outside.jsonc"] },
    { $schema: "https://schemas.maia.dev/config/v999.json" },
  ])("rejects unknown, unsafe, or unsupported input", (input) => {
    expect(maiaConfigDocumentSchema.safeParse(input).success).toBe(false);
  });

  it("publishes the document as a JSON Schema that names its version", () => {
    const schema = maiaConfigJsonSchema();
    expect(schema.type).toBe("object");
    expect(JSON.stringify(schema)).toContain(MAIA_CONFIG_SCHEMA_ID);
    expect(Object.keys(schema)).toContain("properties");
  });

  describe("collection limits", () => {
    // The published JSON Schema, imported back as a validator.
    const publishedValidator = Schema.is(
      SchemaRepresentation.fromJsonSchemaDocument(
        JsonSchema.fromSchemaDraft07(maiaConfigJsonSchema()),
        { patterns: "apply" },
      ),
    );

    it.each([
      { accepted: 64, key: "connections", refused: 65 },
      { accepted: 128, key: "profiles", refused: 129 },
    ] as const)(
      "the runtime and the published schema agree on $accepted and $refused $key",
      ({ accepted, key, refused }) => {
        [
          [accepted, true],
          [refused, false],
        ].forEach(([size, valid]) => {
          expect(
            maiaConfigDocumentSchema.safeParse(document(key, Number(size)))
              .success,
          ).toBe(valid);
          expect(publishedValidator(document(key, Number(size)))).toBe(valid);
        });
      },
    );
  });
});
