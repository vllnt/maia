import { Effect } from "effect";
import { expect, it } from "vitest";

import { makeNodeRuntimeError } from "../runtime/errors/index.js";

import { executeExecutionRequest } from "./application.js";
import { ExecutionSelection } from "./service.js";

const selection = ExecutionSelection.of({
  catalog: () => Effect.die("catalog not used"),
  configureWorkspace: () => Effect.die("configure not used"),
  showWorkspace: () => Effect.die("show not used"),
});

it("rejects execution command dispatch without exact test authority", async () => {
  const result = await Effect.runPromise(
    Effect.flip(
      executeExecutionRequest({
        method: "execution.command.run",
        parameters: {
          argv: [],
          commandId: "command_execution_denied",
          executable: "/usr/bin/true",
          expectedRevision: "1",
          instanceId: "exec_denied",
        },
      }).pipe(Effect.provideService(ExecutionSelection, selection)),
    ),
  );
  expect(result).toMatchObject({
    code: "command_not_implemented",
    retryable: false,
  });
});

it("routes initial placement create/show through the placement database", async () => {
  const methods: string[] = [];
  const placement = {
    createExecutionPlacement: () => {
      methods.push("create");
      return Effect.fail(
        makeNodeRuntimeError("storage_conflict", "create", true),
      );
    },
    showExecutionPlacement: () => {
      methods.push("show");
      return Effect.fail(makeNodeRuntimeError("resource_not_found", "show"));
    },
  };
  const create = executeExecutionRequest(
    {
      method: "execution.placement.create",
      parameters: {
        commandId: "command_place",
        expectedFencingEpoch: "0",
        expectedInstanceRevision: "1",
        expectedPlacementRevision: "0",
        expectedSessionRevision: "1",
        expectedWorkspaceRevision: "2",
        instanceId: "exec_01",
        sessionId: "session_01",
      },
    },
    { placement },
  ).pipe(Effect.provideService(ExecutionSelection, selection), Effect.flip);
  const show = executeExecutionRequest(
    {
      method: "execution.placement.show",
      parameters: { kind: "session", ownerId: "session_01" },
    },
    { placement },
  ).pipe(Effect.provideService(ExecutionSelection, selection), Effect.flip);
  expect(await Effect.runPromise(create)).toMatchObject({
    code: "storage_conflict",
  });
  expect(await Effect.runPromise(show)).toMatchObject({
    code: "resource_not_found",
  });
  expect(methods).toEqual(["create", "show"]);
});

it("rejects worktree dispatch when the adapter is absent", async () => {
  const result = await Effect.runPromise(
    Effect.flip(
      executeExecutionRequest({
        method: "execution.worktree.status",
        parameters: { workspaceId: "workspace_worktree_denied" },
      }).pipe(Effect.provideService(ExecutionSelection, selection)),
    ),
  );
  expect(result).toMatchObject({
    code: "command_not_implemented",
    retryable: false,
  });
});

it("routes every worktree method through the exact adapter operation", async () => {
  const routed: string[] = [];
  const fail = (method: string) => {
    routed.push(method);
    return Effect.fail(makeNodeRuntimeError("storage_conflict", method));
  };
  const worktree = {
    checkpoint: () => fail("execution.checkpoint.create"),
    create: () => fail("execution.worktree.create"),
    import: () => fail("execution.worktree.import"),
    planRemove: () => fail("execution.worktree.remove.plan"),
    reconcile: () => fail("execution.worktree.reconcile"),
    remove: () => fail("execution.worktree.remove.apply"),
    showCheckpoint: () => fail("execution.checkpoint.show"),
    status: () => fail("execution.worktree.status"),
  };
  const requests = [
    {
      method: "execution.checkpoint.create",
      parameters: {
        commandId: "command_checkpoint",
        expectedInstanceRevision: "1",
        instanceId: "exec_worktree",
      },
    },
    {
      method: "execution.checkpoint.show",
      parameters: { checkpointId: "checkpoint_worktree" },
    },
    {
      method: "execution.worktree.create",
      parameters: {
        baseRevision: "a".repeat(40),
        commandId: "command_create",
        expectedProjectRevision: "1",
        kind: "git-worktree",
        projectId: "project_worktree",
        repositoryId: "repository_worktree",
      },
    },
    {
      method: "execution.worktree.import",
      parameters: {
        commandId: "command_import",
        expectedProjectRevision: "1",
        kind: "git-worktree",
        projectId: "project_worktree",
        repositoryId: "repository_worktree",
        rootPath: "/tmp/worktree",
      },
    },
    {
      method: "execution.worktree.reconcile",
      parameters: {
        commandId: "command_reconcile",
        expectedOperationRevision: "1",
        operationId: "operation_worktree",
      },
    },
    {
      method: "execution.worktree.remove.apply",
      parameters: {
        commandId: "command_remove",
        expectedWorkspaceRevision: "1",
        planDigest: `sha256:${"a".repeat(64)}`,
        planId: "plan_worktree",
        workspaceId: "workspace_worktree",
      },
    },
    {
      method: "execution.worktree.remove.plan",
      parameters: { workspaceId: "workspace_worktree" },
    },
    {
      method: "execution.worktree.status",
      parameters: { workspaceId: "workspace_worktree" },
    },
  ] as const;
  const failures = await Promise.all(
    requests.map((request) =>
      Effect.runPromise(
        executeExecutionRequest(request, { worktree }).pipe(
          Effect.provideService(ExecutionSelection, selection),
          Effect.flip,
        ),
      ),
    ),
  );
  expect(
    failures.map((failure) => ({
      code: failure.code,
      message: failure.message,
    })),
  ).toEqual(
    requests.map((request) => ({
      code: "storage_conflict",
      message: request.method,
    })),
  );
  expect(routed.toSorted()).toEqual(
    requests.map((request) => request.method).toSorted(),
  );
});

it("rejects execution file reads without exact test authority", async () => {
  const result = await Effect.runPromise(
    Effect.flip(
      executeExecutionRequest({
        method: "execution.file.read",
        parameters: {
          commandId: "command_file_read_denied",
          expectedRevision: "1",
          instanceId: "exec_file_read_denied",
          relativePath: "README.md",
        },
      }).pipe(Effect.provideService(ExecutionSelection, selection)),
    ),
  );
  expect(result).toMatchObject({
    code: "command_not_implemented",
    retryable: false,
  });
});
