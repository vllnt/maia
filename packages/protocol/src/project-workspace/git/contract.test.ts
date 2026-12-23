import { describe, expect, it } from "vitest";

import {
  workspaceBranchesListParametersSchema,
  workspaceBranchesListResultSchema,
  workspaceCodeHostShowParametersSchema,
  workspaceCodeHostShowResultSchema,
} from "./contract.js";

const accepted = (
  schema: { readonly safeParse: (value: unknown) => { success: boolean } },
  values: readonly unknown[],
) => values.map((value) => schema.safeParse(value).success);

const list = { limit: 50, workspaceId: "workspace_app" } as const;
const branch = {
  committedAt: "2026-11-26T09:00:00.000Z",
  current: true,
  headRevision: "a".repeat(40),
  kind: "local",
  name: "main",
  upstream: "origin/main",
} as const;
const codeHost = {
  host: "github.com",
  kind: "github",
  method: "workspace.code-host.show",
  remote: "origin",
  repository: "acme/app",
  workspaceId: "workspace_app",
} as const;

describe("workspace.branches.list", () => {
  it("bounds the page, the cursor and the query", () => {
    expect(
      accepted(workspaceBranchesListParametersSchema, [
        list,
        { ...list, afterCursor: "refs/heads/main", kind: "all", query: "fix" },
        { ...list, afterCursor: "refs/remotes/origin/main", kind: "remote" },
        { ...list, limit: 100 },
        { ...list, limit: 0 },
        { ...list, limit: 101 },
        { ...list, limit: 1.5 },
        { ...list, afterCursor: "main" },
        { ...list, afterCursor: "refs/tags/v1" },
        { ...list, kind: "tags" },
        { ...list, query: "a\nb" },
        { ...list, query: "x".repeat(256) },
        { ...list, fetch: true },
        { limit: 50 },
      ]),
    ).toEqual([
      true,
      true,
      true,
      true,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
    ]);
  });

  it("answers at most one page of branches with full revisions", () => {
    const page = { items: [branch], method: "workspace.branches.list" };
    expect(
      accepted(workspaceBranchesListResultSchema, [
        page,
        { ...page, nextCursor: "refs/heads/main" },
        { items: [], method: "workspace.branches.list" },
        { ...page, items: Array.from({ length: 101 }, () => branch) },
        { ...page, items: [{ ...branch, headRevision: "abc123" }] },
        { ...page, items: [{ ...branch, kind: "tag" }] },
        { ...page, items: [{ ...branch, name: "" }] },
        { ...page, items: [{ ...branch, ahead: 1 }] },
        { ...page, nextCursor: "main" },
      ]),
    ).toEqual([true, true, true, false, false, false, false, false, false]);
  });
});

describe("workspace.code-host.show", () => {
  it("names a known host with its repository, or unknown", () => {
    expect(
      accepted(workspaceCodeHostShowParametersSchema, [
        { workspaceId: "workspace_app" },
        { remote: "origin", workspaceId: "workspace_app" },
      ]),
    ).toEqual([true, false]);
    expect(
      accepted(workspaceCodeHostShowResultSchema, [
        codeHost,
        { ...codeHost, host: "code.example.com", kind: "unknown" },
        {
          kind: "unknown",
          method: "workspace.code-host.show",
          workspaceId: "workspace_app",
        },
        {
          kind: "github",
          method: "workspace.code-host.show",
          workspaceId: "workspace_app",
        },
        { ...codeHost, repository: undefined },
        { ...codeHost, kind: "forge" },
        { ...codeHost, url: "https://github.com/acme/app.git" },
        { ...codeHost, host: "github.com\n" },
      ]),
    ).toEqual([true, true, true, false, false, false, false, false]);
  });
});
