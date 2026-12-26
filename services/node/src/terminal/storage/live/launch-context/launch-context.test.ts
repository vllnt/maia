import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  claimPreparedExecutionWorktreeOperation,
  prepareExecutionWorktreeCreate,
  settleExecutionWorktreeOperation,
} from "../../../../execution/storage/index.js";
import {
  makeSessionTestDatabase,
  seedSessionTestPrimaryCheckout,
  sessionTestRecordedAt,
  shadowTableWithLooseCopy,
} from "../../../../testing/database/index.js";

import { readLiveTerminalLaunchContext } from "./launch-context.js";

const projectRoot = "/tmp/maia-terminal-launch-context";

const createParameters = {
  baseRevision: "a".repeat(40),
  commandId: "command_terminal_worktree",
  expectedProjectRevision: "1",
  kind: "git-worktree",
  projectId: "project_01",
  repositoryId: "repository_session_test",
} as const;

const readyWorktreeWorkspace = (
  database: ReturnType<typeof makeSessionTestDatabase>,
) => {
  const prepared = prepareExecutionWorktreeCreate(database, {
    parameters: createParameters,
    recordedAt: sessionTestRecordedAt,
    requestDigest: createHash("sha256")
      .update(JSON.stringify(createParameters))
      .digest("hex"),
  });
  const claim = claimPreparedExecutionWorktreeOperation(
    database,
    prepared.operation.id,
    "2026-08-10T08:00:01.000Z",
  );
  if (claim.kind !== "claimed")
    throw new Error("The worktree was not claimed.");
  settleExecutionWorktreeOperation(database, {
    operationId: prepared.operation.id,
    recordedAt: "2026-08-10T08:00:02.000Z",
    settlement: {
      identity: {
        branch: claim.launch.branch,
        dirty: false,
        gitCommonDirectory: claim.launch.expectedGitCommonDirectory,
        gitCommonDirectoryIdentity:
          claim.launch.expectedGitCommonDirectoryIdentity,
        gitDirectory: `${projectRoot}/.git/worktrees/terminal`,
        gitDirectoryIdentity: { device: 1n, inode: 5n },
        headRevision: "a".repeat(40),
        rootIdentity: { device: 1n, inode: 4n },
        rootPath: claim.launch.plannedPath,
      },
      state: "succeeded",
    },
  });
  return {
    plannedPath: claim.launch.plannedPath,
    workspaceId: prepared.workspace.id,
  };
};

describe("live Terminal launch context", () => {
  it("opens in the Project's root with the repository's identity", () => {
    const database = makeSessionTestDatabase();
    seedSessionTestPrimaryCheckout(database, {
      path: projectRoot,
      workspaceId: "workspace_01",
    });
    expect(readLiveTerminalLaunchContext(database, "workspace_01")).toEqual({
      gitCommonDirectory: `${projectRoot}/.git`,
      gitCommonDirectoryIdentity: { device: 2n, inode: 2n },
      rootIdentity: { device: 1n, inode: 1n },
      rootPath: projectRoot,
      workingDirectory: projectRoot,
      workspaceRevision: "2",
    });
    database.close();
  });

  it("opens in a ready worktree with the worktree's own root identity", () => {
    const database = makeSessionTestDatabase();
    seedSessionTestPrimaryCheckout(database, {
      path: projectRoot,
      workspaceId: "workspace_01",
    });
    const worktree = readyWorktreeWorkspace(database);
    const context = readLiveTerminalLaunchContext(
      database,
      worktree.workspaceId,
    );
    expect(context).toMatchObject({
      gitCommonDirectory: `${projectRoot}/.git`,
      gitCommonDirectoryIdentity: { device: 2n, inode: 2n },
      rootIdentity: { device: 1n, inode: 4n },
      rootPath: worktree.plannedPath,
      workingDirectory: worktree.plannedPath,
    });
    expect(context.rootPath).not.toBe(projectRoot);
    database.close();
  });

  it("refuses a stored repository identity that is not text", () => {
    const database = makeSessionTestDatabase();
    seedSessionTestPrimaryCheckout(database, {
      path: projectRoot,
      workspaceId: "workspace_01",
    });
    shadowTableWithLooseCopy(database, "repositories");
    database.exec("UPDATE temp.repositories SET root_device = NULL");
    expect(() =>
      readLiveTerminalLaunchContext(database, "workspace_01"),
    ).toThrow(
      expect.objectContaining({
        code: "storage_corrupt",
        message:
          "A stored row of workspace_checkouts joined with repositories (key workspace_id) is malformed.",
      }),
    );
    database.close();
  });
});
