import { describe, expect, it } from "vitest";

import { MAIA_FEATURE_OPERATIONS } from "../feature/index.js";
import {
  localNodeRequestPayloadSchema,
  localNodeSuccessResultSchema,
} from "../local-node/index.js";

import {
  projectToolRulesShowResultSchema,
  toolRulesFileSchema,
} from "./contract.js";

const rules = [
  { action: "deny", kind: "command", prefix: "git push --force" },
  { action: "ask", kind: "file_change", path: "../**" },
  { action: "allow", kind: "command", prefix: "pnpm test" },
] as const;

describe("tool rules file", () => {
  it("accepts allow, ask and deny rules for commands and file changes", () => {
    expect(toolRulesFileSchema.parse({ rules, schemaVersion: 1 })).toEqual({
      rules,
      schemaVersion: 1,
    });
    expect(
      toolRulesFileSchema.safeParse({ rules: [], schemaVersion: 1 }).success,
    ).toBe(true);
  });

  it.each([
    ["an unknown action", { action: "always", kind: "command", prefix: "ls" }],
    ["an unknown kind", { action: "deny", kind: "network", prefix: "curl" }],
    [
      "a command rule with a path",
      { action: "deny", kind: "command", path: "x" },
    ],
    ["an empty prefix", { action: "deny", kind: "command", prefix: "  " }],
    [
      "a prefix with a control",
      { action: "deny", kind: "command", prefix: "ls\u0007" },
    ],
    [
      "a prefix past 512 bytes",
      { action: "deny", kind: "command", prefix: "x".repeat(513) },
    ],
    [
      "an absolute path glob",
      { action: "deny", kind: "file_change", path: "/etc/**" },
    ],
    [
      "a backslash path glob",
      { action: "deny", kind: "file_change", path: "src\\x" },
    ],
    [
      "an extra key",
      { action: "deny", kind: "command", note: "x", prefix: "ls" },
    ],
  ])("refuses %s", (_, rule) => {
    expect(
      toolRulesFileSchema.safeParse({ rules: [rule], schemaVersion: 1 })
        .success,
    ).toBe(false);
  });

  it("refuses another schema version, more than 64 rules and an extra top-level key", () => {
    const one = rules[0];
    expect(
      toolRulesFileSchema.safeParse({ rules, schemaVersion: 2 }).success,
    ).toBe(false);
    expect(
      toolRulesFileSchema.safeParse({
        rules: Array.from({ length: 65 }, () => one),
        schemaVersion: 1,
      }).success,
    ).toBe(false);
    expect(
      toolRulesFileSchema.safeParse({ extra: true, rules, schemaVersion: 1 })
        .success,
    ).toBe(false);
  });
});

const request = (parameters: unknown) =>
  localNodeRequestPayloadSchema.safeParse({
    method: "project.tool-rules.show",
    parameters,
  }).success;

describe("project.tool-rules.show", () => {
  it("is a paired, CLI read with no receipt", () => {
    const entry = MAIA_FEATURE_OPERATIONS.find(
      ({ method }) => method === "project.tool-rules.show",
    );
    expect(entry?.policy.risk).toBe("read");
    expect(entry?.policy.receipt).toBe("none");
    expect(entry?.sdk).toEqual({ client: "local-node", operation: "call" });
    expect(entry?.projections.cli).toBe(true);
    expect(entry?.projections.paired).toBe(true);
    expect(entry?.projections.agent.access).toBe("unsupported");
  });

  it("takes exactly a Project ID", () => {
    expect(request({ projectId: "project_1" })).toBe(true);
    expect(request({})).toBe(false);
    expect(request({ projectId: "project_1", sessionId: "s" })).toBe(false);
  });

  it("answers the rules of a file, or none without one", () => {
    const shown = {
      method: "project.tool-rules.show",
      projectId: "project_1",
      rules,
      source: "file",
    };
    expect(localNodeSuccessResultSchema.safeParse(shown).success).toBe(true);
    expect(
      projectToolRulesShowResultSchema.safeParse({
        ...shown,
        rules: [],
        source: "none",
      }).success,
    ).toBe(true);
    expect(
      projectToolRulesShowResultSchema.safeParse({ ...shown, source: "none" })
        .success,
    ).toBe(false);
  });
});
