import { lstat, mkdir } from "node:fs/promises";
import { join } from "node:path";

import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import { executionWorktreeGitAdapterInternals } from "./adapter.js";
import {
  createParameters,
  makeFixture,
  removeFixtureRoots,
  runGit,
} from "./testing/worktree-fixture.js";

afterEach(removeFixtureRoots);

describe("W2 managed Git worktree adapter", () => {
  it("reconciles a lost create response from exact Git and physical identity", async () => {
    const fixture = await makeFixture();
    const parameters = createParameters(
      fixture.head,
      "command_worktree_prepare_unknown",
    );
    const prepared = await Effect.runPromise(
      fixture.operations.prepareExecutionWorktreeCreate({
        parameters,
        requestDigest: "a".repeat(64),
      }),
    );
    const claim = await Effect.runPromise(
      fixture.operations.claimPreparedExecutionWorktreeOperation(
        prepared.operation.id,
      ),
    );
    if (claim.kind !== "claimed") throw new Error("Claim missing.");
    await mkdir(join(fixture.root, ".maia-worktrees"), { mode: 0o700 });
    await runGit(fixture.repository, [
      "worktree",
      "add",
      "--no-track",
      "-b",
      claim.launch.branch,
      claim.launch.plannedPath,
      claim.launch.baseRevision,
    ]);
    const unknown = await Effect.runPromise(
      fixture.operations.settleExecutionWorktreeOperation(
        prepared.operation.id,
        { state: "outcome_unknown" },
      ),
    );
    const reconciled = await Effect.runPromise(
      fixture.adapter.reconcile({
        commandId: "command_worktree_reconcile_real",
        expectedOperationRevision: unknown.revision,
        operationId: unknown.id,
      }),
    );
    expect(reconciled).toMatchObject({
      delivery: "new",
      operation: { cleanup: "clean", state: "succeeded" },
      receipt: { method: "execution.worktree.reconcile" },
    });
    const status = await Effect.runPromise(
      fixture.adapter.status(prepared.workspace.id),
    );
    expect(status.workspace.state).toBe("ready");
    fixture.database.close();
  });

  it("rejects a pre-existing branch before Git worktree mutation", async () => {
    const fixture = await makeFixture();
    const parameters = createParameters(
      fixture.head,
      "command_worktree_branch_conflict",
    );
    const prepared = await Effect.runPromise(
      fixture.operations.prepareExecutionWorktreeCreate({
        parameters,
        requestDigest: "b".repeat(64),
      }),
    );
    const launch = await Effect.runPromise(
      fixture.operations.readExecutionWorktreeLaunch(prepared.operation.id),
    );
    await runGit(fixture.repository, ["branch", launch.branch, fixture.head]);
    const result = await Effect.runPromise(
      executionWorktreeGitAdapterInternals.dispatchPrepared(
        {
          database: fixture.operations,
          inspector: fixture.inspector,
          manager: fixture.manager,
        },
        prepared,
      ),
    );
    expect(result.operation).toMatchObject({
      failure: "branch_conflict",
      state: "failed",
    });
    await expect(lstat(launch.plannedPath)).rejects.toMatchObject({
      code: "ENOENT",
    });

    const pathPrepared = await Effect.runPromise(
      fixture.operations.prepareExecutionWorktreeCreate({
        parameters: createParameters(
          fixture.head,
          "command_worktree_path_conflict",
        ),
        requestDigest: "c".repeat(64),
      }),
    );
    const pathLaunch = await Effect.runPromise(
      fixture.operations.readExecutionWorktreeLaunch(pathPrepared.operation.id),
    );
    await mkdir(pathLaunch.plannedPath, { mode: 0o700 });
    const pathResult = await Effect.runPromise(
      executionWorktreeGitAdapterInternals.dispatchPrepared(
        {
          database: fixture.operations,
          inspector: fixture.inspector,
          manager: fixture.manager,
        },
        pathPrepared,
      ),
    );
    expect(pathResult.operation).toMatchObject({
      failure: "path_conflict",
      state: "failed",
    });
    fixture.database.close();
  });

  it("creates on a requested branch and never reuses the command for another branch", async () => {
    const fixture = await makeFixture();
    const parameters = {
      ...createParameters(fixture.head, "command_worktree_requested_branch"),
      branch: "maia/requested-branch",
    };
    const created = await Effect.runPromise(fixture.adapter.create(parameters));
    expect(created.operation.state).toBe("succeeded");
    const launch = await Effect.runPromise(
      fixture.operations.readExecutionWorktreeLaunch(created.operation.id),
    );
    expect(launch.branch).toBe("maia/requested-branch");
    const current = await runGit(launch.plannedPath, [
      "branch",
      "--show-current",
    ]);
    expect(current.stdout.trim()).toBe("maia/requested-branch");
    const duplicate = await Effect.runPromise(
      fixture.adapter.create(parameters),
    );
    expect(duplicate).toMatchObject({
      delivery: "duplicate",
      operation: { id: created.operation.id },
    });
    await expect(
      Effect.runPromise(
        fixture.adapter.create({ ...parameters, branch: "maia/other-branch" }),
      ),
    ).rejects.toMatchObject({ code: "storage_conflict" });
    fixture.database.close();
  });
});
