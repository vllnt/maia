import { describe, expect, it } from "vitest";

import {
  DEFAULT_MAIA_CONFIG,
  MAIA_CONFIG_SCHEMA_ID,
  MAIA_CONFIG_VERSION,
  maiaConfigDocumentSchema,
  maiaConfigVersionSchema,
} from "./configuration.js";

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
});
