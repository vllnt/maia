import assert from "node:assert/strict";
import test from "node:test";

import {
  createLocalNodeClient,
  type LocalNodeClient,
  MAIA_PROTOCOL_VERSION,
  MaiaClientError,
} from "../index.js";

const recordedAt = "2026-08-22T00:00:00.000Z";
const head = "a".repeat(40);
const workspace = {
  createdAt: recordedAt,
  id: "workspace_worktree",
  kind: "git-worktree",
  name: "worktree-test",
  projectId: "project_worktree",
  revision: "2",
  schemaVersion: 1,
  state: "ready",
  updatedAt: recordedAt,
} as const;
const checkout = {
  baseRevision: head,
  branch: "maia/workspace_worktree",
  createdAt: recordedAt,
  dirty: false,
  headRevision: head,
  id: "checkout_worktree",
  locationId: "location_worktree",
  mode: "git-worktree",
  ownership: {
    cleanup: "plan-required",
    creationReceiptId: "receipt_worktree_create",
    kind: "maia-created",
  },
  repositoryId: "repository_worktree",
  revision: "2",
  role: "primary",
  schemaVersion: 1,
  state: "ready",
  updatedAt: recordedAt,
  workspaceId: workspace.id,
} as const;
const operation = {
  checkoutId: checkout.id,
  cleanup: "clean",
  commandId: "command_worktree_create",
  id: "operation_worktree",
  instanceId: "exec_worktree",
  kind: "create",
  repositoryId: checkout.repositoryId,
  revision: "3",
  schemaVersion: "maia.execution-worktree/v1alpha1",
  state: "succeeded",
  workspaceId: workspace.id,
  workspaceRevision: workspace.revision,
} as const;
const receipt = (
  commandId: string,
  method: string,
  targetId: string = workspace.id,
) => ({
  actorId: "actor_local_user",
  aggregateRevision: workspace.revision,
  commandId,
  createdAt: recordedAt,
  eventCursor: "2",
  method,
  receiptId: `receipt_${commandId}`,
  schemaVersion: 1,
  state: "succeeded",
  target: { id: targetId, type: "workspace" },
  updatedAt: recordedAt,
});
const checkpoint = {
  byteLength: 100,
  contentDigest: `sha256:${"b".repeat(64)}`,
  createdAt: recordedAt,
  id: "checkpoint_worktree",
  instanceId: "exec_worktree",
  kind: "clean-git",
  repositoryId: checkout.repositoryId,
  revision: "1",
  schemaVersion: "maia.execution-worktree/v1alpha1",
  sourceRevision: head,
  workspaceId: workspace.id,
} as const;

const resultFor = (method: string): unknown => {
  switch (method) {
    case "execution.worktree.create":
      return {
        checkout,
        delivery: "new",
        method,
        operation,
        receipt: receipt(operation.commandId, method),
        workspace,
      };
    case "execution.worktree.import": {
      const commandId = "command_worktree_import";
      return {
        checkout: {
          ...checkout,
          ownership: { cleanup: "unregister-only", kind: "imported" },
        },
        delivery: "new",
        method,
        operation: { ...operation, commandId, kind: "import" },
        receipt: receipt(commandId, method),
        workspace,
      };
    }
    case "execution.worktree.status":
      return {
        checkout,
        instance: {
          id: checkpoint.instanceId,
          profileId: "execution_profile_local_worktree",
          providerId: "provider_local_host",
          revision: "2",
          schemaVersion: "maia.execution/v1alpha1",
          state: "folder-bound",
          trust: "trusted_worktree",
          workspaceId: workspace.id,
        },
        latestOperation: operation,
        method,
        trust: "trusted_worktree",
        variant: "local-worktree",
        workspace,
      };
    case "execution.worktree.reconcile": {
      const commandId = "command_worktree_reconcile";
      return {
        delivery: "new",
        method,
        operation,
        receipt: receipt(commandId, method),
      };
    }
    case "execution.worktree.remove.plan":
      return {
        method,
        plan: {
          blockers: [],
          checkoutId: checkout.id,
          checkoutRevision: checkout.revision,
          digest: `sha256:${"c".repeat(64)}`,
          eligible: true,
          id: "plan_worktree",
          instanceId: checkpoint.instanceId,
          instanceRevision: "2",
          workspaceId: workspace.id,
          workspaceRevision: workspace.revision,
        },
      };
    case "execution.worktree.remove.apply": {
      const commandId = "command_worktree_remove";
      return {
        delivery: "new",
        method,
        operation: { ...operation, commandId, kind: "remove" },
        receipt: receipt(commandId, method),
      };
    }
    case "execution.checkpoint.create": {
      const commandId = "command_checkpoint_create";
      return {
        checkpoint,
        delivery: "new",
        method,
        operation: {
          checkpointId: checkpoint.id,
          commandId,
          id: "operation_checkpoint",
          instanceId: checkpoint.instanceId,
          instanceRevision: "2",
          repositoryId: checkpoint.repositoryId,
          revision: "3",
          schemaVersion: "maia.execution-worktree/v1alpha1",
          state: "succeeded",
          workspaceId: workspace.id,
        },
        receipt: {
          ...receipt(commandId, method, checkpoint.instanceId),
          aggregateRevision: "2",
          target: { id: checkpoint.instanceId, type: "execution_instance" },
        },
      };
    }
    case "execution.checkpoint.show":
      return { checkpoint, method };
    default:
      throw new Error(`Unexpected method ${method}`);
  }
};

const makeClient = (methods: string[]): LocalNodeClient =>
  createLocalNodeClient({
    request(envelope) {
      const method = (envelope.payload as { readonly method: string }).method;
      methods.push(method);
      return Promise.resolve({
        correlationId: envelope.messageId,
        kind: "response",
        messageId: `response_${String(methods.length)}`,
        payload: { ok: true, result: resultFor(method) },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
    },
  });

void test("routes all typed W2 worktree operations and validates request identity", async () => {
  const methods: string[] = [];
  const client = makeClient(methods);
  await client.createExecutionWorktree(
    {
      baseRevision: head,
      commandId: operation.commandId,
      expectedProjectRevision: "1",
      kind: "git-worktree",
      projectId: workspace.projectId,
      repositoryId: checkout.repositoryId,
    },
    { messageId: "request_create" },
  );
  await client.importExecutionWorktree(
    {
      commandId: "command_worktree_import",
      expectedProjectRevision: "1",
      kind: "git-worktree",
      projectId: workspace.projectId,
      repositoryId: checkout.repositoryId,
      rootPath: "/tmp/worktree",
    },
    { messageId: "request_import" },
  );
  await client.showExecutionWorktreeStatus(
    { workspaceId: workspace.id },
    { messageId: "request_status" },
  );
  await client.reconcileExecutionWorktree(
    {
      commandId: "command_worktree_reconcile",
      expectedOperationRevision: operation.revision,
      operationId: operation.id,
    },
    { messageId: "request_reconcile" },
  );
  const plan = await client.planExecutionWorktreeRemove(
    { workspaceId: workspace.id },
    { messageId: "request_plan" },
  );
  await client.removeExecutionWorktree(
    {
      commandId: "command_worktree_remove",
      expectedWorkspaceRevision: workspace.revision,
      planDigest: plan.plan.digest,
      planId: plan.plan.id,
      workspaceId: workspace.id,
    },
    { messageId: "request_remove" },
  );
  await client.createExecutionCheckpoint(
    {
      commandId: "command_checkpoint_create",
      expectedInstanceRevision: "2",
      instanceId: checkpoint.instanceId,
    },
    { messageId: "request_checkpoint_create" },
  );
  await client.showExecutionCheckpoint(
    { checkpointId: checkpoint.id },
    { messageId: "request_checkpoint_show" },
  );
  assert.deepEqual(methods, [
    "execution.worktree.create",
    "execution.worktree.import",
    "execution.worktree.status",
    "execution.worktree.reconcile",
    "execution.worktree.remove.plan",
    "execution.worktree.remove.apply",
    "execution.checkpoint.create",
    "execution.checkpoint.show",
  ]);
});

void test("rejects a worktree status response for another workspace", async () => {
  const client = makeClient([]);
  await assert.rejects(
    client.showExecutionWorktreeStatus(
      { workspaceId: "workspace_other" },
      { messageId: "request_status_mismatch" },
    ),
    (error: unknown) =>
      error instanceof MaiaClientError && error.code === "invalid_response",
  );
});
