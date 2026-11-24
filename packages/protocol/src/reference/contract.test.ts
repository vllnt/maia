import { describe, expect, it } from "vitest";

import { COORDINATOR_TOOL_OPERATIONS } from "../coordinator-tool/index.js";
import { agentExposureOf } from "../feature/index.js";
import {
  localNodeRequestPayloadSchema,
  localNodeSuccessResultSchema,
  RECEIPT_LIST_NON_FILTER_METHODS,
} from "../local-node/index.js";

import {
  referenceResolveParametersSchema as parameters,
  referenceResolveResultSchema as result,
} from "./contract.js";
import { REFERENCE_FEATURE } from "./feature.js";
import { MAX_REFERENCE_CANDIDATES, REFERENCE_KINDS } from "./policy.js";

const resolved = {
  id: "session_0123456789abcdef0123456789abcdef",
  kind: "session",
  label: "Fix the build",
  match: "name",
  method: "reference.resolve",
  outcome: "resolved",
  projectId: "project_01",
} as const;

const candidate = (index: number) => ({
  id: `session_${String(index)}`,
  label: "Fix the build",
});

describe("reference.resolve contract", () => {
  it("accepts a reference, or a default request for a Project or Workspace", () => {
    const accepted = [
      { kind: "session", reference: "3fa9" },
      { kind: "workspace", projectId: "project_01", reference: "main" },
      { kind: "connection", reference: "work account" },
      { kind: "project" },
      { kind: "workspace", path: "/Users/me/src/app" },
    ];
    expect(
      accepted.map((input) => parameters.safeParse(input).success),
    ).toEqual(accepted.map(() => true));
    expect(REFERENCE_KINDS).toEqual([
      "connection",
      "container",
      "project",
      "session",
      "workspace",
    ]);
  });

  it("rejects a path beside a reference, a default for other kinds and excess input", () => {
    const rejected = [
      { kind: "session", path: "/tmp", reference: "x" },
      { kind: "session" },
      { kind: "connection", path: "/tmp" },
      { kind: "project", projectId: "project_01" },
      { kind: "connection", projectId: "project_01", reference: "work" },
      { kind: "project", projectId: "project_01", reference: "app" },
      { kind: "session", reference: "bidi\u202Eoverride" },
      { kind: "workspace", path: "relative/path" },
      { kind: "workspace", path: `/${"a".repeat(4096)}` },
      { kind: "session", reference: "" },
      { kind: "session", reference: "two\nlines" },
      { kind: "node", reference: "x" },
      { extra: true, kind: "session", reference: "x" },
    ];
    expect(
      rejected.map((input) => parameters.safeParse(input).success),
    ).toEqual(rejected.map(() => false));
  });

  it("answers one resolved resource or two to eight candidates", () => {
    expect(result.safeParse(resolved).success).toBe(true);
    const ambiguous = {
      candidates: [candidate(1), candidate(2)],
      kind: "session",
      method: "reference.resolve",
      outcome: "ambiguous",
    } as const;
    expect(result.safeParse(ambiguous).success).toBe(true);
    expect(
      result.safeParse({ ...ambiguous, candidates: [candidate(1)] }).success,
    ).toBe(false);
    expect(
      result.safeParse({
        ...ambiguous,
        candidates: Array.from(
          { length: MAX_REFERENCE_CANDIDATES + 1 },
          (_, index) => candidate(index),
        ),
      }).success,
    ).toBe(false);
    expect(result.safeParse({ ...resolved, match: "guess" }).success).toBe(
      false,
    );
    expect(result.safeParse({ ...resolved, extra: 1 }).success).toBe(false);
  });

  it("is a Local Node read the coordinator may call, outside the receipt filter", () => {
    expect(
      localNodeRequestPayloadSchema.safeParse({
        method: "reference.resolve",
        parameters: { kind: "project", path: "/srv/app" },
      }).success,
    ).toBe(true);
    expect(localNodeSuccessResultSchema.safeParse(resolved).success).toBe(true);
    expect(agentExposureOf("reference.resolve").access).toBe("unsupported");
    expect(COORDINATOR_TOOL_OPERATIONS).toContain("reference.resolve");
    expect(RECEIPT_LIST_NON_FILTER_METHODS).toContain("reference.resolve");
    const [operation] = REFERENCE_FEATURE.operations;
    expect([operation.policy.risk, operation.sdk.operation]).toEqual([
      "read",
      "call",
    ]);
  });
});
