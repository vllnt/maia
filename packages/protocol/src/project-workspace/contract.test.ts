import { describe, expect, it } from "vitest";

import { localNodeRequestPayloadSchema } from "../local-node.js";

import {
  projectRegisterResultSchema,
  workspaceRepositoryAttachParametersSchema,
  workspaceShowResultSchema,
} from "./contract.js";

const recordedAt = "2026-08-09T20:00:00.000Z";
const revision = "a".repeat(40);

const graph = {
  checkout: {
    baseRevision: revision,
    branch: "main",
    createdAt: recordedAt,
    dirty: false,
    headRevision: revision,
    id: "checkout_01",
    locationId: "location_01",
    mode: "canonical",
    ownership: { cleanup: "never", kind: "canonical" },
    repositoryId: "repository_01",
    revision: "1",
    role: "primary",
    schemaVersion: 1,
    state: "ready",
    updatedAt: recordedAt,
    workspaceId: "workspace_01",
  },
  project: {
    createdAt: recordedAt,
    id: "project_01",
    name: "Maia",
    revision: "1",
    schemaVersion: 1,
    updatedAt: recordedAt,
  },
  repository: {
    createdAt: recordedAt,
    id: "repository_01",
    locationId: "location_01",
    name: "Maia",
    projectId: "project_01",
    revision: "1",
    schemaVersion: 1,
    updatedAt: recordedAt,
    vcs: "git",
  },
  workspace: {
    createdAt: recordedAt,
    id: "workspace_01",
    kind: "local-main",
    name: "main",
    projectId: "project_01",
    revision: "1",
    schemaVersion: 1,
    state: "ready",
    updatedAt: recordedAt,
  },
} as const;

describe("project and workspace protocol", () => {
  it("parses strict registration input and its bounded graph result", () => {
    expect(
      localNodeRequestPayloadSchema.parse({
        method: "project.register",
        parameters: {
          commandId: "command_01",
          expectedRevision: "0",
          name: "  Maia  ",
          rootPath: "/code/maia",
        },
      }),
    ).toEqual({
      method: "project.register",
      parameters: {
        commandId: "command_01",
        expectedRevision: "0",
        name: "Maia",
        rootPath: "/code/maia",
      },
    });

    expect(
      projectRegisterResultSchema.parse({
        ...graph,
        delivery: "new",
        method: "project.register",
        receipt: {
          actorId: "actor_local_user",
          aggregateRevision: "1",
          commandId: "command_01",
          createdAt: recordedAt,
          eventCursor: "1",
          method: "project.register",
          receiptId: "receipt_01",
          schemaVersion: 1,
          state: "succeeded",
          target: { id: "project_01", type: "project" },
          updatedAt: recordedAt,
        },
      }),
    ).toMatchObject({ project: { id: "project_01" } });
  });

  it("rejects excess fields, oversized revisions, and ambiguous Git identities", () => {
    expect(
      localNodeRequestPayloadSchema.safeParse({
        method: "project.register",
        parameters: {
          commandId: "command_01",
          expectedRevision: "0",
          name: "Maia",
          rootPath: "/code/maia",
          trusted: true,
        },
      }).success,
    ).toBe(false);
    expect(
      workspaceRepositoryAttachParametersSchema.safeParse({
        commandId: "command_02",
        expectedRevision: "9223372036854775808",
        name: "Docs",
        rootPath: "/code/docs",
        workspaceId: "workspace_01",
      }).success,
    ).toBe(false);
    expect(
      workspaceShowResultSchema.safeParse({
        checkouts: [{ ...graph.checkout, headRevision: "a".repeat(41) }],
        method: "workspace.show",
        workspace: graph.workspace,
      }).success,
    ).toBe(false);
    expect(
      localNodeRequestPayloadSchema.safeParse({
        method: "project.register",
        parameters: {
          commandId: "command_01",
          expectedRevision: "0",
          name: `safe${String.fromCodePoint(27)}]0;owned${String.fromCodePoint(7)}\nforged`,
          rootPath: "/code/maia",
        },
      }).success,
    ).toBe(false);
    [
      "2026-99-09T20:00:00.000Z",
      "2025-02-29T20:00:00Z",
      "2026-02-31T20:00:00Z",
      "2026-08-09T24:00:00Z",
    ].forEach((invalidTimestamp) => {
      expect(
        projectRegisterResultSchema.safeParse({
          ...graph,
          delivery: "new",
          method: "project.register",
          project: { ...graph.project, createdAt: invalidTimestamp },
          receipt: {
            actorId: "actor_local_user",
            aggregateRevision: "1",
            commandId: "command_01",
            createdAt: recordedAt,
            eventCursor: "1",
            method: "project.register",
            receiptId: "receipt_01",
            schemaVersion: 1,
            state: "succeeded",
            target: { id: "project_01", type: "project" },
            updatedAt: recordedAt,
          },
        }).success,
      ).toBe(false);
    });
  });

  it("rejects non-objects and extra parameters for every new query", () => {
    [
      { method: "project.list", parameters: [] },
      {
        method: "project.show",
        parameters: { extra: true, projectId: "project_01" },
      },
      { method: "workspace.list", parameters: "workspace_01" },
      { method: "workspace.show", parameters: 1 },
      {
        method: "receipt.get",
        parameters: { commandId: "command_01", extra: true },
      },
    ].forEach((input) => {
      expect(localNodeRequestPayloadSchema.safeParse(input).success).toBe(
        false,
      );
    });
  });
});
