import { describe, expect, it } from "vitest";

import {
  AGENT_DEFINITION_SCHEMA_VERSION,
  type AgentDefinition,
  agentDefinitionReferenceSchema,
  agentDefinitionSchema,
  agentDefinitionSnapshotSchema,
  encodeAgentDefinition,
} from "./definition.js";

const reference = {
  contentDigest: `sha256:${"a".repeat(64)}`,
  key: "maia",
  version: "1",
};
const definition: AgentDefinition = {
  key: "maia",
  name: "Maia",
  prompt: "Fixture text.",
  provenance: { kind: "distribution", source: reference },
  requestedOperationIds: ["session.show", "node.status"],
  schemaVersion: AGENT_DEFINITION_SCHEMA_VERSION,
  skillRefs: [{ ...reference, key: "review" }],
  version: "1",
};

describe("ordinary Agent definition contract", () => {
  it.each([
    definition,
    {
      ...definition,
      key: "research",
      name: "Research",
      prompt: "Other fixture.",
    },
  ])("uses the same schema for $name", (value) => {
    expect(agentDefinitionSchema.parse(value)).toEqual(value);
    expect(
      agentDefinitionSnapshotSchema.parse({
        definition: value,
        reference: { ...reference, key: value.key },
      }).definition,
    ).toEqual(value);
  });

  it("accepts exact upper bounds and user-source provenance", () => {
    const value = {
      ...definition,
      key: "k".repeat(128),
      name: "n".repeat(128),
      prompt: "p".repeat(16_384),
      provenance: { kind: "user", source: reference },
      skillRefs: Array.from({ length: 32 }, (_, index) => ({
        ...reference,
        key: `skill${String(index)}`,
      })),
      version: "v".repeat(128),
    };
    expect(agentDefinitionSchema.parse(value)).toEqual(value);
  });

  it("validates digest syntax without claiming content verification", () => {
    expect(
      agentDefinitionSnapshotSchema.safeParse({
        definition,
        reference: { ...reference, contentDigest: `sha256:${"b".repeat(64)}` },
      }).success,
    ).toBe(true);
  });

  it("permits no requested operations or Skills", () => {
    expect(
      agentDefinitionSchema.safeParse({
        ...definition,
        requestedOperationIds: [],
        skillRefs: [],
      }).success,
    ).toBe(true);
  });

  it.each([
    { name: "" },
    { name: " " },
    { name: "x".repeat(129) },
    { prompt: "" },
    { prompt: "\0" },
    { prompt: "x".repeat(16_385) },
    { prompt: "é".repeat(8193) },
    { key: "../maia" },
    { version: "" },
    { version: "x".repeat(129) },
    { schemaVersion: "maia.agent-definition/v2" },
    { requestedOperationIds: ["shell.execute"] },
    { requestedOperationIds: ["node.status", "node.status"] },
    { requestedOperationIds: Array.from({ length: 33 }, () => "node.status") },
    {
      skillRefs: Array.from({ length: 33 }, (_, index) => ({
        ...reference,
        key: `s${String(index)}`,
      })),
    },
    { skillRefs: [reference, reference] },
    { admittedTools: [] },
    { actor: "local" },
    { workspaceId: "w" },
    { grants: ["shell"] },
    { path: "/tmp/agent" },
    { provenance: { ...definition.provenance, path: "/tmp/source" } },
  ])("rejects invalid or authority-bearing fields: %j", (fields) => {
    expect(
      agentDefinitionSchema.safeParse({ ...definition, ...fields }).success,
    ).toBe(false);
  });

  it.each([
    { key: "/tmp/skill" },
    { key: "file:skill" },
    { key: "" },
    { key: "x".repeat(129) },
    { contentDigest: "latest" },
    { contentDigest: `sha256:${"A".repeat(64)}` },
    { version: "" },
    { path: "skills/review.md" },
    { actor: "user" },
  ])("rejects malformed exact references at every boundary: %j", (fields) => {
    const invalid = { ...reference, ...fields };
    expect(agentDefinitionReferenceSchema.safeParse(invalid).success).toBe(
      false,
    );
    expect(
      agentDefinitionSchema.safeParse({ ...definition, skillRefs: [invalid] })
        .success,
    ).toBe(false);
    expect(
      agentDefinitionSchema.safeParse({
        ...definition,
        provenance: { kind: "distribution", source: invalid },
      }).success,
    ).toBe(false);
  });

  it("requires exact snapshot key/version and rejects excess fields", () => {
    [{ key: "other" }, { version: "2" }, { grants: [] }].forEach((fields) => {
      expect(
        agentDefinitionSnapshotSchema.safeParse({
          definition,
          reference: { ...reference, ...fields },
        }).success,
      ).toBe(false);
    });
    expect(
      agentDefinitionSnapshotSchema.safeParse({
        actor: "user",
        definition,
        reference,
      }).success,
    ).toBe(false);
  });

  it("encodes normalized identity independently of object insertion order", () => {
    const reordered = {
      ...Object.fromEntries(Object.entries(definition).reverse()),
      provenance: {
        kind: "distribution",
        source: Object.fromEntries(Object.entries(reference).reverse()),
      },
    };
    expect(encodeAgentDefinition(agentDefinitionSchema.parse(reordered))).toBe(
      encodeAgentDefinition(definition),
    );
    expect(JSON.parse(encodeAgentDefinition(definition))).toEqual(definition);
    [
      { prompt: "Changed." },
      { version: "2" },
      { requestedOperationIds: ["node.status", "session.show"] as const },
      {
        skillRefs: [
          {
            ...reference,
            contentDigest: `sha256:${"b".repeat(64)}`,
            key: "review",
          },
        ],
      },
    ].forEach((changed) => {
      expect(encodeAgentDefinition({ ...definition, ...changed })).not.toBe(
        encodeAgentDefinition(definition),
      );
    });
  });
});
