import { describe, expect, it } from "vitest";

import {
  EXECUTION_SCHEMA_VERSION,
  LOCAL_HOST_PROVIDER_ID,
} from "../catalog/index.js";

import {
  EXECUTION_WORKTREE_SCHEMA_VERSION,
  executionWorktreeCheckpointCreateResultSchema,
  executionWorktreeCreateParametersSchema,
  executionWorktreeCreateResultSchema,
  executionWorktreeImportParametersSchema,
  executionWorktreeImportResultSchema,
  executionWorktreeRemovePlanResultSchema,
  executionWorktreeStatusResultSchema,
  LOCAL_WORKTREE_PROFILE_ID,
} from "./contract.js";

const recordedAt = "2026-08-22T00:00:00.000Z";
const workspace = {
  createdAt: recordedAt,
  id: "workspace_worktree_01",
  kind: "git-worktree",
  name: "worktree-01",
  projectId: "project_01",
  revision: "1",
  schemaVersion: 1,
  state: "provisioning",
  updatedAt: recordedAt,
} as const;
const checkoutFolder = {
  baseRevision: "a".repeat(40),
  branch: "maia/workspace-worktree-01",
  createdAt: recordedAt,
  dirty: false,
  headRevision: "a".repeat(40),
  id: "checkout_worktree_01",
  locationId: "location_worktree_01",
  mode: "git-worktree",
  ownership: {
    cleanup: "plan-required",
    creationReceiptId: "receipt_worktree_create_01",
    kind: "maia-created",
  },
  repositoryId: "repository_01",
  revision: "1",
  role: "primary",
  schemaVersion: 1,
  state: "provisioning",
  updatedAt: recordedAt,
  workspaceId: workspace.id,
} as const;
const operation = {
  checkoutFolderId: checkoutFolder.id,
  cleanup: "pending",
  commandId: "command_worktree_create_01",
  id: "operation_worktree_create_01",
  kind: "create",
  repositoryId: checkoutFolder.repositoryId,
  revision: "1",
  schemaVersion: EXECUTION_WORKTREE_SCHEMA_VERSION,
  state: "prepared",
  workspaceId: workspace.id,
  workspaceRevision: workspace.revision,
} as const;
const receipt = {
  actorId: "actor_local_user",
  aggregateRevision: workspace.revision,
  commandId: operation.commandId,
  createdAt: recordedAt,
  eventCursor: "1",
  method: "execution.worktree.create",
  receiptId: "receipt_worktree_create_01",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: workspace.id, type: "workspace" },
  updatedAt: recordedAt,
} as const;

const createResult = {
  checkoutFolder,
  delivery: "new",
  method: "execution.worktree.create",
  operation,
  receipt,
  workspace,
} as const;

const instance = {
  id: "exec_worktree_01",
  profileId: LOCAL_WORKTREE_PROFILE_ID,
  providerId: LOCAL_HOST_PROVIDER_ID,
  revision: "1",
  schemaVersion: EXECUTION_SCHEMA_VERSION,
  state: "folder-bound",
  trust: "trusted_worktree",
  workspaceId: workspace.id,
} as const;

describe("execution worktree candidate contract", () => {
  it("accepts exact create/import inputs and rejects option, path, and excess input", () => {
    expect(
      executionWorktreeCreateParametersSchema.safeParse({
        baseRevision: "a".repeat(40),
        commandId: operation.commandId,
        expectedProjectRevision: "1",
        kind: "git-worktree",
        projectId: workspace.projectId,
        repositoryId: checkoutFolder.repositoryId,
      }).success,
    ).toBe(true);
    expect(
      executionWorktreeCreateParametersSchema.safeParse({
        baseRevision: "main",
        commandId: operation.commandId,
        expectedProjectRevision: "1",
        kind: "git-worktree",
        projectId: workspace.projectId,
        repositoryId: checkoutFolder.repositoryId,
      }).success,
    ).toBe(false);
    expect(
      executionWorktreeImportParametersSchema.safeParse({
        commandId: "command_worktree_import_01",
        expectedProjectRevision: "1",
        kind: "git-worktree",
        projectId: workspace.projectId,
        repositoryId: checkoutFolder.repositoryId,
        rootPath: "/tmp/worktree",
      }).success,
    ).toBe(true);
    expect(
      executionWorktreeImportParametersSchema.safeParse({
        commandId: "command_worktree_import_01",
        expectedProjectRevision: "1",
        kind: "git-worktree",
        projectId: workspace.projectId,
        repositoryId: checkoutFolder.repositoryId,
        rootPath: "../worktree",
      }).success,
    ).toBe(false);
    expect(
      executionWorktreeImportParametersSchema.safeParse({
        commandId: "command_worktree_import_01",
        expectedProjectRevision: "1",
        extra: true,
        kind: "git-worktree",
        projectId: workspace.projectId,
        repositoryId: checkoutFolder.repositoryId,
        rootPath: "/tmp/worktree",
      }).success,
    ).toBe(false);
  });

  it("correlates creation receipt, Workspace, checkout, and operation", () => {
    expect(
      executionWorktreeCreateResultSchema.safeParse(createResult).success,
    ).toBe(true);
    const hostile = [
      { ...createResult, workspace: { ...workspace, kind: "local-main" } },
      {
        ...createResult,
        operation: { ...operation, workspaceId: "workspace_other" },
      },
      {
        ...createResult,
        checkoutFolder: { ...checkoutFolder, repositoryId: "repository_other" },
      },
      {
        ...createResult,
        receipt: { ...receipt, actorId: "actor_other" },
      },
      {
        ...createResult,
        receipt: { ...receipt, aggregateRevision: "2" },
      },
      {
        ...createResult,
        receipt: { ...receipt, target: { id: workspace.id, type: "project" } },
      },
    ];
    hostile.forEach((value) => {
      expect(executionWorktreeCreateResultSchema.safeParse(value).success).toBe(
        false,
      );
    });
  });

  it("names the Session that asked for its coding child, on creation only", () => {
    const session = { ...receipt, actorId: "actor_session_parent" };
    expect(
      executionWorktreeCreateResultSchema.safeParse({
        ...createResult,
        receipt: session,
      }).success,
    ).toBe(true);
    expect(
      executionWorktreeImportResultSchema.safeParse({
        ...createResult,
        method: "execution.worktree.import",
        operation: { ...operation, kind: "import" },
        receipt: { ...session, method: "execution.worktree.import" },
      }).success,
    ).toBe(false);
  });

  it("requires profile-correlated trusted-worktree status", () => {
    const status = {
      checkoutFolder: { ...checkoutFolder, state: "ready" },
      instance,
      latestOperation: {
        ...operation,
        cleanup: "clean",
        instanceId: instance.id,
        state: "succeeded",
      },
      method: "execution.worktree.status",
      trust: "trusted_worktree",
      variant: "local-worktree",
      workspace: { ...workspace, state: "ready" },
    } as const;
    expect(executionWorktreeStatusResultSchema.safeParse(status).success).toBe(
      true,
    );
    expect(
      executionWorktreeStatusResultSchema.safeParse({
        ...status,
        instance: { ...instance, trust: "trusted_host" },
      }).success,
    ).toBe(false);
    expect(
      executionWorktreeStatusResultSchema.safeParse({
        ...status,
        latestOperation: { ...status.latestOperation, workspaceId: "other" },
      }).success,
    ).toBe(false);
  });

  it("requires removal eligibility to match its bounded blockers", () => {
    const result = {
      method: "execution.worktree.remove.plan",
      plan: {
        blockers: [],
        checkoutFolderId: checkoutFolder.id,
        checkoutFolderRevision: "1",
        digest: `sha256:${"b".repeat(64)}`,
        eligible: true,
        id: "plan_worktree_remove_01",
        instanceId: instance.id,
        instanceRevision: "1",
        workspaceId: workspace.id,
        workspaceRevision: "2",
      },
    } as const;
    expect(
      executionWorktreeRemovePlanResultSchema.safeParse(result).success,
    ).toBe(true);
    expect(
      executionWorktreeRemovePlanResultSchema.safeParse({
        ...result,
        plan: { ...result.plan, blockers: ["worktree_dirty"], eligible: true },
      }).success,
    ).toBe(false);
  });

  it("correlates a clean-Git checkpoint with its instance receipt", () => {
    const checkpointOperation = {
      checkpointId: "checkpoint_worktree_01",
      commandId: "command_checkpoint_01",
      id: "operation_checkpoint_01",
      instanceId: instance.id,
      instanceRevision: "2",
      repositoryId: checkoutFolder.repositoryId,
      revision: "2",
      schemaVersion: EXECUTION_WORKTREE_SCHEMA_VERSION,
      state: "succeeded",
      workspaceId: workspace.id,
    } as const;
    const checkpoint = {
      byteLength: 0,
      contentDigest: `sha256:${"e".repeat(64)}`,
      createdAt: recordedAt,
      id: checkpointOperation.checkpointId,
      instanceId: instance.id,
      kind: "clean-git",
      repositoryId: checkoutFolder.repositoryId,
      revision: "1",
      schemaVersion: EXECUTION_WORKTREE_SCHEMA_VERSION,
      sourceRevision: "a".repeat(40),
      workspaceId: workspace.id,
    } as const;
    const result = {
      checkpoint,
      delivery: "new",
      method: "execution.checkpoint.create",
      operation: checkpointOperation,
      receipt: {
        ...receipt,
        aggregateRevision: checkpointOperation.instanceRevision,
        commandId: checkpointOperation.commandId,
        method: "execution.checkpoint.create",
        target: { id: instance.id, type: "execution_instance" },
      },
    } as const;
    expect(
      executionWorktreeCheckpointCreateResultSchema.safeParse(result).success,
    ).toBe(true);
    expect(
      executionWorktreeCheckpointCreateResultSchema.safeParse({
        ...result,
        checkpoint: { ...checkpoint, id: "checkpoint_other" },
      }).success,
    ).toBe(false);
  });
});
