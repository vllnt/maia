import { describe, expect, it } from "vitest";

import { executionWorktreeCreateRequestDigest } from "./request-digest.js";

/** Receipts store these digests, so a replayed command must hash to the same value across releases. */
describe("execution worktree create request digest", () => {
  const create = {
    baseRevision: "a".repeat(40),
    commandId: "command_worktree",
    expectedProjectRevision: "1",
    kind: "git-worktree",
    projectId: "project_1",
    repositoryId: "repository_1",
  } as const;

  it("leaves the digest of a create without a branch alone", () => {
    expect(executionWorktreeCreateRequestDigest(create)).toBe(
      "894db4844a4e70aa085ebdcbdbc8385cc70593126d28ed63312c86fbbef866bc",
    );
  });

  it("binds a requested branch when present", () => {
    const named = executionWorktreeCreateRequestDigest({
      ...create,
      branch: "maia/df-d-kpi",
    });
    expect(named).not.toBe(executionWorktreeCreateRequestDigest(create));
    expect(named).not.toBe(
      executionWorktreeCreateRequestDigest({
        ...create,
        branch: "maia/df-d-other",
      }),
    );
  });
});
