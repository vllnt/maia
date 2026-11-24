import { describe, expect, it } from "vitest";

import { MAX_AGENT_INSTRUCTION_BYTES } from "../agents/effect-schema.js";
import { findEventKind } from "../event/index.js";
import { MAIA_FEATURE_OPERATIONS } from "../feature/index.js";
import {
  localNodeRequestPayloadSchema,
  localNodeSuccessResultSchema,
  receiptListParametersSchema,
} from "../local-node/index.js";

import {
  MAX_PROJECT_INSTRUCTIONS_BYTES,
  projectInstructionsChangeConfirmParametersSchema,
  projectInstructionsChangeConfirmResultSchema,
  projectInstructionsChangedSchema,
  projectInstructionsChangePreviewParametersSchema,
  projectInstructionsChangePreviewResultSchema,
  projectInstructionsShowParametersSchema,
  projectInstructionsShowResultSchema,
} from "./contract.js";

const at = "2026-11-23T10:00:00.000Z";
const digest = `sha256:${"b".repeat(64)}`;
const change = {
  commandId: "command_01",
  expectedRevision: "0",
  projectId: "project_01",
  text: "Run the tests before you finish.",
};
const confirmation = {
  inputDigest: digest,
  proof: "p".repeat(43),
  validUntil: "2026-11-23T10:00:30.000Z",
};
const preview = {
  ...change,
  ...confirmation,
  actorId: "actor_local_user",
  method: "project.instructions.change.preview",
};
const receipt = {
  actorId: "actor_local_user",
  aggregateRevision: "1",
  commandId: change.commandId,
  createdAt: at,
  eventCursor: "1",
  method: "project.instructions.change.confirm",
  receiptId: "receipt_01",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: change.projectId, type: "project-instructions" },
  updatedAt: at,
};
const confirmed = {
  actorId: "actor_local_user",
  commandId: change.commandId,
  delivery: "new",
  digest,
  expectedRevision: "0",
  inputDigest: digest,
  method: "project.instructions.change.confirm",
  projectId: change.projectId,
  receipt,
  revision: "1",
};
const shown = {
  instructions: {
    digest,
    projectId: change.projectId,
    revision: "1",
    text: change.text,
    updatedAt: at,
  },
  method: "project.instructions.show",
  projectId: change.projectId,
};
const NONE: unknown = JSON.parse("null");

const previewAccepts = (overrides: object) =>
  projectInstructionsChangePreviewParametersSchema.safeParse({
    ...change,
    ...overrides,
  }).success;
/** What the preview schema says of a change with `text`: nothing when it accepts it. */
const refusal = (text: string): string => {
  const parsed = projectInstructionsChangePreviewParametersSchema.safeParse({
    ...change,
    text,
  });
  return parsed.success ? "" : String(parsed.error);
};
const confirmAccepts = (overrides: object) =>
  projectInstructionsChangeConfirmParametersSchema.safeParse({
    ...change,
    ...confirmation,
    ...overrides,
  }).success;
const confirmedAccepts = (overrides: object) =>
  projectInstructionsChangeConfirmResultSchema.safeParse({
    ...confirmed,
    ...overrides,
  }).success;

const cases = [
  [
    "project.instructions.show",
    { projectId: change.projectId },
    shown,
    projectInstructionsShowParametersSchema,
    projectInstructionsShowResultSchema,
  ],
  [
    "project.instructions.change.preview",
    change,
    preview,
    projectInstructionsChangePreviewParametersSchema,
    projectInstructionsChangePreviewResultSchema,
  ],
  [
    "project.instructions.change.confirm",
    { ...change, ...confirmation },
    confirmed,
    projectInstructionsChangeConfirmParametersSchema,
    projectInstructionsChangeConfirmResultSchema,
  ],
] as const;

describe("Project instructions protocol", () => {
  it("maps three strict human-only operations, and only the confirmation takes a receipt filter", () => {
    cases.forEach(([method, parameters, result, inputSchema, outputSchema]) => {
      expect(inputSchema.parse(parameters)).toEqual(parameters);
      expect(outputSchema.parse(result)).toEqual(result);
      expect(
        localNodeRequestPayloadSchema.parse({ method, parameters }),
      ).toEqual({ method, parameters });
      expect(localNodeSuccessResultSchema.parse(result)).toEqual(result);
      expect(
        MAIA_FEATURE_OPERATIONS.find((entry) => entry.method === method)
          ?.projections.agent.access,
      ).toBe("human-only");
      expect(
        receiptListParametersSchema.safeParse({ limit: 1, method }).success,
      ).toBe(method.endsWith(".confirm"));
      expect(
        inputSchema.safeParse({ ...parameters, actorId: "forged" }).success,
      ).toBe(false);
    });
  });

  it("caps the text in UTF-8 bytes, not characters, and accepts an empty text as a clear", () => {
    const limit = MAX_PROJECT_INSTRUCTIONS_BYTES;
    expect(previewAccepts({ text: "a".repeat(limit) })).toBe(true);
    expect(previewAccepts({ text: "a".repeat(limit + 1) })).toBe(false);
    const fitsInBytes = "é".repeat(limit / 2);
    const fitsInCharacters = "é".repeat(limit / 2 + 1);
    expect(fitsInCharacters.length).toBeLessThanOrEqual(limit);
    expect(previewAccepts({ text: fitsInBytes })).toBe(true);
    expect(previewAccepts({ text: fitsInCharacters })).toBe(false);
    expect(previewAccepts({ text: "" })).toBe(true);
    expect(previewAccepts({ text: "a\u0000b" })).toBe(false);
  });

  it("holds the Agent instruction cap, and refuses a text over it naming the cap", () => {
    const limit = MAX_PROJECT_INSTRUCTIONS_BYTES;
    expect(limit).toBe(16_384);
    expect(limit).toBe(MAX_AGENT_INSTRUCTION_BYTES);
    expect(refusal("a".repeat(limit + 1))).toContain(
      "at most 16384 UTF-8 bytes",
    );
    expect(refusal("é".repeat(limit / 2 + 1))).toContain(
      "at most 16384 UTF-8 bytes",
    );
    expect(refusal("a".repeat(limit))).toBe("");
  });

  it("names the revision it replaces: 0 for a first write, never a padded or unbounded number", () => {
    expect(previewAccepts({ expectedRevision: "0" })).toBe(true);
    expect(previewAccepts({ expectedRevision: "7" })).toBe(true);
    expect(previewAccepts({ expectedRevision: "01" })).toBe(false);
    expect(previewAccepts({ expectedRevision: "-1" })).toBe(false);
    expect(previewAccepts({ expectedRevision: "9223372036854775808" })).toBe(
      false,
    );
  });

  it("shows no record before the first write and never a revision 0 record", () => {
    expect(
      projectInstructionsShowResultSchema.parse({
        ...shown,
        instructions: NONE,
      }).instructions,
    ).toBeNull();
    expect(
      projectInstructionsShowResultSchema.safeParse({
        ...shown,
        instructions: { ...shown.instructions, revision: "0" },
      }).success,
    ).toBe(false);
    expect(
      projectInstructionsShowResultSchema.safeParse({
        ...shown,
        instructions: { ...shown.instructions, text: "" },
      }).success,
    ).toBe(true);
  });

  it("requires the confirmation to repeat a well-formed digest, proof and expiry", () => {
    expect(confirmAccepts({})).toBe(true);
    expect(confirmAccepts({ inputDigest: "sha256:short" })).toBe(false);
    expect(confirmAccepts({ proof: "bad" })).toBe(false);
    expect(confirmAccepts({ validUntil: "tomorrow" })).toBe(false);
    expect(
      projectInstructionsChangeConfirmParametersSchema.safeParse(change)
        .success,
    ).toBe(false);
  });

  it("binds a confirmed change to its Project, its receipt and the next revision", () => {
    expect(confirmedAccepts({})).toBe(true);
    expect(confirmedAccepts({ revision: "2" })).toBe(false);
    expect(
      confirmedAccepts({
        receipt: { ...receipt, target: { ...receipt.target, id: "x" } },
      }),
    ).toBe(false);
    expect(
      confirmedAccepts({
        receipt: { ...receipt, target: { id: "project_01", type: "a" } },
      }),
    ).toBe(false);
    expect(
      confirmedAccepts({ receipt: { ...receipt, aggregateRevision: "2" } }),
    ).toBe(false);
    expect(
      confirmedAccepts({ receipt: { ...receipt, actorId: "someone_else" } }),
    ).toBe(false);
    expect(confirmedAccepts({ text: change.text })).toBe(false);
  });

  it("registers an event that carries the digest and the revision, never the text", () => {
    const payload = {
      digest,
      previousRevision: "0",
      projectId: change.projectId,
      revision: "1",
    };
    expect(projectInstructionsChangedSchema.parse(payload)).toEqual(payload);
    expect(
      projectInstructionsChangedSchema.safeParse({
        ...payload,
        text: change.text,
      }).success,
    ).toBe(false);
    const kind = findEventKind("project.instructions.changed");
    expect(kind?.exposure).toBe("internal");
    expect(kind?.payloadSchema).toBeDefined();
    expect(kind?.maxPayloadBytes).toBeLessThanOrEqual(512);
  });
});
