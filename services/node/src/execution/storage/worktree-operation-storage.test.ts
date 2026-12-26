import { createHash } from "node:crypto";
import { basename } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import {
  makeMigratedTestDatabase,
  seedSessionTestProject,
} from "../../testing/database/index.js";

import { readExecutionInstanceLaunchIdentity } from "./placement-database-operations/index.js";
import {
  claimPreparedExecutionWorktreeCheckpoint,
  prepareExecutionWorktreeCheckpoint,
  reconcileRunningExecutionWorktreeCheckpoints,
  settleExecutionWorktreeCheckpoint,
  showExecutionWorktreeCheckpoint,
} from "./worktree-checkpoint-storage.js";
import {
  claimPreparedExecutionWorktreeOperation,
  planExecutionWorktreeRemove,
  prepareExecutionWorktreeCreate,
  prepareExecutionWorktreeRemove,
  readExecutionWorktreeOperation,
  reconcileDispatchingExecutionWorktrees,
  reconcileExecutionWorktreeOperation,
  settleExecutionWorktreeOperation,
  showExecutionWorktreeStatus,
} from "./worktree-operation-storage.js";

const recordedAt = "2026-08-22T00:00:00.000Z";
const rootPath = "/tmp/maia-worktree-storage-repository";
const gitCommonDirectory = `${rootPath}/.git`;

const digest = (value: unknown): string =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

const makeDatabase = (): DatabaseSync => {
  const database = makeMigratedTestDatabase(recordedAt);
  seedSessionTestProject(database, "project_worktree", {
    name: "Worktree",
    recordedAt,
  });
  database.exec(`
    INSERT INTO repositories(
      repository_id, project_id, name, location_id, root_path, root_path_key,
      root_device, root_inode, git_common_directory,
      git_common_directory_key, git_common_device, git_common_inode,
      vcs, revision, created_at, updated_at
    ) VALUES (
      'repository_worktree', 'project_worktree', 'Worktree',
      'location_worktree_main', '${rootPath}', '${rootPath}', '1', '2',
      '${gitCommonDirectory}', '${gitCommonDirectory}', '1', '3',
      'git', 1, '${recordedAt}', '${recordedAt}'
    );
  `);
  return database;
};

const createParameters = (commandId: string) => ({
  baseRevision: "a".repeat(40),
  commandId,
  expectedProjectRevision: "1",
  kind: "git-worktree" as const,
  projectId: "project_worktree",
  repositoryId: "repository_worktree",
});

const prepareCreate = (
  database: DatabaseSync,
  commandId: string,
  actorId?: string,
) =>
  prepareExecutionWorktreeCreate(database, {
    ...(actorId === undefined ? {} : { actorId }),
    parameters: createParameters(commandId),
    recordedAt,
    requestDigest: digest(createParameters(commandId)),
  });

const settledIdentity = (launch: {
  readonly branch: string;
  readonly expectedGitCommonDirectory: string;
  readonly expectedGitCommonDirectoryIdentity: {
    readonly device: bigint;
    readonly inode: bigint;
  };
  readonly plannedPath: string;
}) => ({
  branch: launch.branch,
  dirty: false,
  gitCommonDirectory: launch.expectedGitCommonDirectory,
  gitCommonDirectoryIdentity: launch.expectedGitCommonDirectoryIdentity,
  gitDirectory: `${gitCommonDirectory}/worktrees/${basename(launch.plannedPath)}`,
  gitDirectoryIdentity: { device: 1n, inode: 5n },
  headRevision: "a".repeat(40),
  rootIdentity: { device: 1n, inode: 4n },
  rootPath: launch.plannedPath,
});

const createReadyWorktree = (
  database: DatabaseSync,
  commandId = "command_worktree_create",
) => {
  const prepared = prepareCreate(database, commandId);
  const claim = claimPreparedExecutionWorktreeOperation(
    database,
    prepared.operation.id,
    "2026-08-22T00:00:01.000Z",
  );
  if (claim.kind !== "claimed") throw new Error("Worktree was not claimed.");
  const operation = settleExecutionWorktreeOperation(database, {
    operationId: prepared.operation.id,
    recordedAt: "2026-08-22T00:00:02.000Z",
    settlement: {
      identity: settledIdentity(claim.launch),
      state: "succeeded",
    },
  });
  return { operation, prepared };
};

describe("execution worktree storage", () => {
  it("refuses preparation for an archived Project before recording intent", () => {
    using database = makeDatabase();
    database.exec(
      "UPDATE projects SET archived_at = updated_at WHERE project_id = 'project_worktree'",
    );
    expect(() => prepareCreate(database, "command_worktree_archived")).toThrow(
      expect.objectContaining({
        code: "storage_conflict",
        message: expect.stringContaining("Project is archived"),
      }),
    );
    expect(
      database.prepare("SELECT * FROM execution_worktree_operations").all(),
    ).toEqual([]);
    database.exec(
      "UPDATE projects SET archived_at = NULL WHERE project_id = 'project_worktree'",
    );
    expect(
      prepareCreate(database, "command_worktree_archived").operation.state,
    ).toBe("prepared");
  });

  it("persists intent and receipt before any Git mutation and replays exactly", () => {
    const database = makeDatabase();
    const prepared = prepareCreate(database, "command_worktree_prepare");
    expect(prepared).toMatchObject({
      checkout: { mode: "git-worktree", state: "provisioning" },
      delivery: "new",
      operation: {
        cleanup: "pending",
        kind: "create",
        state: "prepared",
        workspaceRevision: "1",
      },
      receipt: {
        method: "execution.worktree.create",
        target: { id: prepared.workspace.id, type: "workspace" },
      },
      workspace: { kind: "git-worktree", state: "provisioning" },
    });
    expect(
      database
        .prepare("SELECT count(*) AS count FROM execution_worktree_identities")
        .get(),
    ).toEqual({ count: 0 });
    expect(
      database
        .prepare("SELECT count(*) AS count FROM execution_instances")
        .get(),
    ).toEqual({ count: 0 });

    const duplicate = prepareCreate(database, "command_worktree_prepare");
    expect(duplicate).toMatchObject({
      delivery: "duplicate",
      operation: { id: prepared.operation.id, state: "prepared" },
      receipt: { receiptId: prepared.receipt.receiptId },
      workspace: { id: prepared.workspace.id },
    });
    database.close();
  });

  it("receipts a create and its reconciliation to the actor that asked, the operator by default", () => {
    const database = makeDatabase();
    const operator = prepareCreate(database, "command_worktree_operator");
    expect(operator.receipt.actorId).toBe("actor_local_user");

    const child = prepareCreate(
      database,
      "command_worktree_child",
      "actor_session_parent",
    );
    expect(child.receipt.actorId).toBe("actor_session_parent");
    expect(
      prepareCreate(database, "command_worktree_child", "actor_session_parent"),
    ).toMatchObject({
      delivery: "duplicate",
      receipt: { actorId: "actor_session_parent" },
    });

    claimPreparedExecutionWorktreeOperation(
      database,
      child.operation.id,
      "2026-08-22T00:00:01.000Z",
    );
    reconcileDispatchingExecutionWorktrees(
      database,
      "2026-08-22T00:00:02.000Z",
    );
    const parameters = {
      commandId: "command_worktree_child_reconcile",
      expectedOperationRevision: readExecutionWorktreeOperation(
        database,
        child.operation.id,
      ).revision,
      operationId: child.operation.id,
    };
    const reconcile = {
      actorId: "actor_session_parent",
      parameters,
      recordedAt: "2026-08-22T00:00:03.000Z",
      requestDigest: digest(parameters),
    };
    expect(
      reconcileExecutionWorktreeOperation(database, reconcile),
    ).toMatchObject({
      delivery: "new",
      receipt: { actorId: "actor_session_parent" },
    });
    expect(
      reconcileExecutionWorktreeOperation(database, reconcile),
    ).toMatchObject({
      delivery: "duplicate",
      receipt: { actorId: "actor_session_parent" },
    });
    database.close();
  });

  it("claims once and settles exact physical identity into trusted-worktree status", () => {
    const database = makeDatabase();
    const prepared = prepareCreate(database, "command_worktree_settle");
    const claim = claimPreparedExecutionWorktreeOperation(
      database,
      prepared.operation.id,
      "2026-08-22T00:00:01.000Z",
    );
    expect(claim.kind).toBe("claimed");
    if (claim.kind !== "claimed") throw new Error("Worktree was not claimed.");
    expect(
      claimPreparedExecutionWorktreeOperation(
        database,
        prepared.operation.id,
        "2026-08-22T00:00:01.500Z",
      ),
    ).toMatchObject({ kind: "not-dispatchable" });

    const settled = settleExecutionWorktreeOperation(database, {
      operationId: prepared.operation.id,
      recordedAt: "2026-08-22T00:00:02.000Z",
      settlement: {
        identity: settledIdentity(claim.launch),
        state: "succeeded",
      },
    });
    expect(settled).toMatchObject({
      cleanup: "clean",
      state: "succeeded",
    });
    const status = showExecutionWorktreeStatus(database, prepared.workspace.id);
    expect(status).toMatchObject({
      instance: {
        profileId: "execution_profile_local_worktree",
        trust: "trusted_worktree",
      },
      latestOperation: { id: prepared.operation.id, state: "succeeded" },
      trust: "trusted_worktree",
      variant: "local-worktree",
      workspace: { state: "ready" },
    });
    if (status.instance === undefined) throw new Error("Instance missing.");
    expect(
      readExecutionInstanceLaunchIdentity(database, status.instance.id),
    ).toMatchObject({
      instanceId: status.instance.id,
      rootPath: claim.launch.plannedPath,
      workspaceId: prepared.workspace.id,
    });
    expect(database.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    database.close();
  });

  it("rejects a settled identity that differs from prepared authority", () => {
    const database = makeDatabase();
    const prepared = prepareCreate(database, "command_worktree_identity");
    const claim = claimPreparedExecutionWorktreeOperation(
      database,
      prepared.operation.id,
      "2026-08-22T00:00:01.000Z",
    );
    if (claim.kind !== "claimed") throw new Error("Worktree was not claimed.");
    expect(() =>
      settleExecutionWorktreeOperation(database, {
        operationId: prepared.operation.id,
        recordedAt: "2026-08-22T00:00:02.000Z",
        settlement: {
          identity: {
            ...settledIdentity(claim.launch),
            rootPath: "/tmp/hostile-replacement",
          },
          state: "succeeded",
        },
      }),
    ).toThrow(/differs from its prepared authority/u);
    expect(
      readExecutionWorktreeOperation(database, prepared.operation.id),
    ).toMatchObject({ state: "dispatching" });
    database.close();
  });

  it("fences dispatching restart state as outcome_unknown without inventing identity", () => {
    const database = makeDatabase();
    const prepared = prepareCreate(database, "command_worktree_recovery");
    claimPreparedExecutionWorktreeOperation(
      database,
      prepared.operation.id,
      "2026-08-22T00:00:01.000Z",
    );
    expect(
      reconcileDispatchingExecutionWorktrees(
        database,
        "2026-08-22T00:00:02.000Z",
      ),
    ).toBe(1);
    expect(
      readExecutionWorktreeOperation(database, prepared.operation.id),
    ).toMatchObject({ cleanup: "unknown", state: "outcome_unknown" });
    expect(
      database
        .prepare("SELECT count(*) AS count FROM execution_worktree_identities")
        .get(),
    ).toEqual({ count: 0 });
    expect(
      reconcileDispatchingExecutionWorktrees(
        database,
        "2026-08-22T00:00:03.000Z",
      ),
    ).toBe(0);
    database.close();
  });

  it("plans removal read-only, blocks dirty state, and applies only an unchanged plan", () => {
    const database = makeDatabase();
    const ready = createReadyWorktree(database);
    const workspaceId = ready.prepared.workspace.id;
    const plan = planExecutionWorktreeRemove(database, workspaceId);
    expect(plan.plan).toMatchObject({
      blockers: [],
      eligible: true,
      workspaceId,
    });
    const beforeReceipts = database
      .prepare("SELECT count(*) AS count FROM command_receipts")
      .get();
    expect(planExecutionWorktreeRemove(database, workspaceId)).toEqual(plan);
    expect(
      database.prepare("SELECT count(*) AS count FROM command_receipts").get(),
    ).toEqual(beforeReceipts);

    database
      .prepare(
        "UPDATE execution_worktree_identities SET dirty = 1 WHERE workspace_id = ?",
      )
      .run(workspaceId);
    const blocked = planExecutionWorktreeRemove(database, workspaceId);
    expect(blocked.plan).toMatchObject({
      blockers: ["worktree_dirty"],
      eligible: false,
    });
    expect(() =>
      prepareExecutionWorktreeRemove(database, {
        parameters: {
          commandId: "command_remove_blocked",
          expectedWorkspaceRevision: plan.plan.workspaceRevision,
          planDigest: plan.plan.digest,
          planId: plan.plan.id,
          workspaceId,
        },
        recordedAt: "2026-08-22T00:00:03.000Z",
        requestDigest: digest("remove-blocked"),
      }),
    ).toThrow(/blocked or changed/u);
    database.close();
  });

  it("refuses a discard once a stopped Session uses the Workspace, as the removal commits", () => {
    const database = makeDatabase();
    const ready = createReadyWorktree(database);
    const workspaceId = ready.prepared.workspace.id;
    const plan = planExecutionWorktreeRemove(database, workspaceId).plan;
    const parameters = {
      commandId: "command_remove_discard",
      expectedWorkspaceRevision: plan.workspaceRevision,
      planDigest: plan.digest,
      planId: plan.id,
      workspaceId,
    };
    database
      .prepare(
        "INSERT INTO sessions(session_id, workspace_id, workspace_revision, runtime, profile, state, revision, created_at, updated_at) VALUES ('session_adopted', ?, ?, 'pi', 'pi-rpc', 'stopped', 1, ?, ?)",
      )
      .run(
        workspaceId,
        BigInt(plan.workspaceRevision),
        "2026-08-22T00:00:02.000Z",
        "2026-08-22T00:00:02.000Z",
      );
    expect(
      planExecutionWorktreeRemove(database, workspaceId).plan,
    ).toMatchObject({ eligible: true });
    expect(() =>
      prepareExecutionWorktreeRemove(database, {
        parameters,
        recordedAt: "2026-08-22T00:00:03.000Z",
        requestDigest: digest(parameters),
        unreferencedOnly: true,
      }),
    ).toThrow(/Session uses the Workspace/u);
    expect(
      database
        .prepare("SELECT state FROM workspaces WHERE workspace_id = ?")
        .get(workspaceId),
    ).toEqual({ state: "ready" });
    expect(
      prepareExecutionWorktreeRemove(database, {
        parameters,
        recordedAt: "2026-08-22T00:00:04.000Z",
        requestDigest: digest(parameters),
      }),
    ).toMatchObject({ operation: { kind: "remove", state: "prepared" } });
    database.close();
  });

  it("persists removal before cleanup and retains an exact terminal ownership record", () => {
    const database = makeDatabase();
    const ready = createReadyWorktree(database);
    const workspaceId = ready.prepared.workspace.id;
    const plan = planExecutionWorktreeRemove(database, workspaceId).plan;
    const parameters = {
      commandId: "command_remove_apply",
      expectedWorkspaceRevision: plan.workspaceRevision,
      planDigest: plan.digest,
      planId: plan.id,
      workspaceId,
    };
    const prepared = prepareExecutionWorktreeRemove(database, {
      parameters,
      recordedAt: "2026-08-22T00:00:03.000Z",
      requestDigest: digest(parameters),
    });
    expect(prepared).toMatchObject({
      delivery: "new",
      operation: { kind: "remove", state: "prepared" },
    });
    expect(
      prepareExecutionWorktreeRemove(database, {
        parameters,
        recordedAt: "2026-08-22T00:00:03.000Z",
        requestDigest: digest(parameters),
      }),
    ).toMatchObject({
      delivery: "duplicate",
      operation: { id: prepared.operation.id },
    });
    const claim = claimPreparedExecutionWorktreeOperation(
      database,
      prepared.operation.id,
      "2026-08-22T00:00:04.000Z",
    );
    expect(claim).toMatchObject({ kind: "claimed" });
    expect(
      settleExecutionWorktreeOperation(database, {
        operationId: prepared.operation.id,
        recordedAt: "2026-08-22T00:00:05.000Z",
        settlement: {
          identity:
            claim.kind === "claimed"
              ? settledIdentity(claim.launch)
              : (() => {
                  throw new Error("Worktree was not claimed.");
                })(),
          state: "succeeded",
        },
      }),
    ).toMatchObject({ cleanup: "clean", state: "succeeded" });
    expect(
      database
        .prepare(
          `SELECT lifecycle_state AS state FROM execution_worktree_identities
           WHERE workspace_id = ?`,
        )
        .get(workspaceId),
    ).toEqual({ state: "removed" });
    const instanceId = showExecutionWorktreeStatus(database, workspaceId)
      .instance?.id;
    if (instanceId === undefined) throw new Error("Instance missing.");
    expect(() =>
      readExecutionInstanceLaunchIdentity(database, instanceId),
    ).toThrow(/worktree execution identity is unavailable/u);
    expect(database.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    database.close();
  });

  it("creates a worktree whose folder reuses a removed worktree's device and inode, never two live ones", () => {
    const database = makeDatabase();
    const first = createReadyWorktree(database, "command_worktree_first");
    const workspaceId = first.prepared.workspace.id;
    const { plan } = planExecutionWorktreeRemove(database, workspaceId);
    const parameters = {
      commandId: "command_worktree_first_remove",
      expectedWorkspaceRevision: plan.workspaceRevision,
      planDigest: plan.digest,
      planId: plan.id,
      workspaceId,
    };
    const removal = prepareExecutionWorktreeRemove(database, {
      parameters,
      recordedAt: "2026-08-22T00:00:03.000Z",
      requestDigest: digest(parameters),
    });
    const claim = claimPreparedExecutionWorktreeOperation(
      database,
      removal.operation.id,
      "2026-08-22T00:00:04.000Z",
    );
    if (claim.kind !== "claimed") throw new Error("Removal was not claimed.");
    settleExecutionWorktreeOperation(database, {
      operationId: removal.operation.id,
      recordedAt: "2026-08-22T00:00:05.000Z",
      settlement: {
        identity: settledIdentity(claim.launch),
        state: "succeeded",
      },
    });
    const second = createReadyWorktree(database, "command_worktree_second");
    expect(second.operation).toMatchObject({ state: "succeeded" });
    expect(
      database
        .prepare(
          `SELECT lifecycle_state AS state FROM execution_worktree_identities
           WHERE root_device = '1' AND root_inode = '4'
           ORDER BY lifecycle_state`,
        )
        .all(),
    ).toEqual([{ state: "ready" }, { state: "removed" }]);
    expect(() =>
      createReadyWorktree(database, "command_worktree_third"),
    ).toThrow(/UNIQUE constraint failed/u);
    database.close();
  });

  it("creates one clean-Git checkpoint with receipt and active-operation fencing", () => {
    const database = makeDatabase();
    const ready = createReadyWorktree(database);
    const instance = showExecutionWorktreeStatus(
      database,
      ready.prepared.workspace.id,
    ).instance;
    if (instance === undefined) throw new Error("Instance missing.");
    const parameters = {
      commandId: "command_checkpoint_create",
      expectedInstanceRevision: instance.revision,
      instanceId: instance.id,
    };
    const prepared = prepareExecutionWorktreeCheckpoint(database, {
      parameters,
      recordedAt: "2026-08-22T00:00:03.000Z",
      requestDigest: digest(parameters),
    });
    expect(prepared).toMatchObject({
      delivery: "new",
      operation: { instanceRevision: "2", state: "prepared" },
    });
    expect(
      prepareExecutionWorktreeCheckpoint(database, {
        parameters,
        recordedAt: "2026-08-22T00:00:03.000Z",
        requestDigest: digest(parameters),
      }),
    ).toMatchObject({
      delivery: "duplicate",
      operation: { id: prepared.operation.id },
    });
    const claim = claimPreparedExecutionWorktreeCheckpoint(
      database,
      prepared.operation.id,
      "2026-08-22T00:00:04.000Z",
    );
    expect(claim).toMatchObject({ kind: "claimed", launch: { dirty: false } });
    const settled = settleExecutionWorktreeCheckpoint(database, {
      operationId: prepared.operation.id,
      recordedAt: "2026-08-22T00:00:05.000Z",
      settlement: {
        byteLength: 0,
        contentDigest: `sha256:${"f".repeat(64)}`,
        sourceRevision: "a".repeat(40),
        state: "succeeded",
      },
    });
    expect(settled).toMatchObject({ state: "succeeded" });
    if (settled.state !== "succeeded") throw new Error("Checkpoint missing.");
    expect(
      showExecutionWorktreeCheckpoint(database, settled.checkpointId),
    ).toMatchObject({
      checkpoint: {
        byteLength: 0,
        contentDigest: `sha256:${"f".repeat(64)}`,
        kind: "clean-git",
        sourceRevision: "a".repeat(40),
      },
    });
    database.close();
  });

  it("fences a running checkpoint on restart and releases its active-operation slot", () => {
    const database = makeDatabase();
    const ready = createReadyWorktree(database);
    const instance = showExecutionWorktreeStatus(
      database,
      ready.prepared.workspace.id,
    ).instance;
    if (instance === undefined) throw new Error("Instance missing.");
    const parameters = {
      commandId: "command_checkpoint_recovery",
      expectedInstanceRevision: instance.revision,
      instanceId: instance.id,
    };
    const prepared = prepareExecutionWorktreeCheckpoint(database, {
      parameters,
      recordedAt: "2026-08-22T00:00:03.000Z",
      requestDigest: digest(parameters),
    });
    claimPreparedExecutionWorktreeCheckpoint(
      database,
      prepared.operation.id,
      "2026-08-22T00:00:04.000Z",
    );
    expect(
      reconcileRunningExecutionWorktreeCheckpoints(
        database,
        "2026-08-22T00:00:05.000Z",
      ),
    ).toBe(1);
    expect(
      database
        .prepare(
          "SELECT count(*) AS count FROM execution_active_operations WHERE instance_id = ?",
        )
        .get(instance.id),
    ).toEqual({ count: 0 });
    expect(
      settleExecutionWorktreeCheckpoint(database, {
        operationId: prepared.operation.id,
        recordedAt: "2026-08-22T00:00:06.000Z",
        settlement: {
          failure: "identity_changed",
          state: "failed",
        },
      }),
    ).toMatchObject({ state: "outcome_unknown" });
    database.close();
  });

  it("rejects stale Project revisions before writing a receipt", () => {
    const database = makeDatabase();
    expect(() =>
      prepareExecutionWorktreeCreate(database, {
        parameters: {
          ...createParameters("command_worktree_stale"),
          expectedProjectRevision: "2",
        },
        recordedAt,
        requestDigest: digest("stale"),
      }),
    ).toThrow(/changed before preparation/u);
    expect(
      database.prepare("SELECT count(*) AS count FROM command_receipts").get(),
    ).toEqual({ count: 0 });
    database.close();
  });
});
