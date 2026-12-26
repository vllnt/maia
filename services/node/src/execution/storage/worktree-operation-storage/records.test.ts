import { describe, expect, it } from "vitest";

import {
  decodeLaunch,
  nullValue,
  operationIdFromCommand,
  toOperation,
} from "./records.js";

describe("worktree operation storage records", () => {
  it("maps persisted operation rows across states and rejects invalid launch kinds", () => {
    const baseRow = {
      checkoutId: "checkout_1",
      cleanup: "clean",
      commandId: "command_1",
      failure: nullValue,
      id: "operation_1",
      instanceId: "exec_1",
      kind: "create",
      repositoryId: "repository_1",
      revision: 2n,
      state: "succeeded",
      workspaceId: "workspace_1",
      workspaceRevision: 3n,
    };
    expect(toOperation(baseRow)).toMatchObject({
      id: "operation_1",
      instanceId: "exec_1",
      revision: "2",
      state: "succeeded",
      workspaceRevision: "3",
    });

    expect(() =>
      decodeLaunch({
        baseRevision: "a".repeat(40),
        branch: "maia/worktree",
        expectedGitCommonDevice: "1",
        expectedGitCommonDirectory: "/tmp/repo/.git",
        expectedGitCommonInode: "2",
        kind: "invalid",
        ownershipKind: "maia-created",
        plannedPath: "/tmp/worktree",
        projectId: "project_1",
        repositoryRootDevice: "1",
        repositoryRootInode: "3",
        repositoryRootPath: "/tmp/repo",
      }),
    ).toThrow(/launch record is invalid/u);

    expect(() =>
      operationIdFromCommand({
        actorId: "actor_local_user",
        aggregateRevision: "1",
        createdAt: "2026-08-22T00:00:00.000Z",
        duplicate: false,
        eventCursor: "1",
        method: "execution.worktree.create",
        receiptId: "receipt_1",
        resultJson: "not-json",
        targetId: "workspace_1",
        targetType: "workspace",
      }),
    ).toThrow(/receipt is invalid/u);
  });
});
