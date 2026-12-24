import { lstat, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import {
  createParameters,
  makeFixture,
  removeFixtureRoots,
  runGit,
} from "./testing/worktree-fixture.js";

afterEach(removeFixtureRoots);

describe("W2 managed Git worktree adapter", () => {
  it("creates, observes, checkpoints, dirty-blocks, and removes one managed worktree", async () => {
    const fixture = await makeFixture();
    const hookSentinel = join(fixture.root, "hook-fired");
    await writeFile(
      join(fixture.repository, ".git", "hooks", "post-checkout"),
      `#!/bin/sh\nprintf 'unsafe\\n' > '${hookSentinel}'\n`,
      { encoding: "utf8", mode: 0o700 },
    );
    const parameters = createParameters(
      fixture.head,
      "command_worktree_create_real",
    );
    const created = await Effect.runPromise(fixture.adapter.create(parameters));
    expect(created).toMatchObject({
      operation: { cleanup: "clean", state: "succeeded" },
      workspace: { state: "ready" },
    });
    const launch = await Effect.runPromise(
      fixture.operations.readExecutionWorktreeLaunch(created.operation.id),
    );
    const createdPath = launch.plannedPath;
    expect(createdPath).toContain("/.maia-worktrees/");
    const createdMetadata = await lstat(createdPath);
    expect(createdMetadata.isDirectory()).toBe(true);
    await expect(lstat(hookSentinel)).rejects.toMatchObject({ code: "ENOENT" });
    const duplicate = await Effect.runPromise(
      fixture.adapter.create(parameters),
    );
    expect(duplicate).toMatchObject({
      delivery: "duplicate",
      operation: { id: created.operation.id, state: "succeeded" },
      receipt: { receiptId: created.receipt.receiptId },
    });

    const status = await Effect.runPromise(
      fixture.adapter.status(created.workspace.id),
    );
    if (status.instance === undefined) throw new Error("Instance missing.");
    const checkpoint = await Effect.runPromise(
      fixture.adapter.checkpoint({
        commandId: "command_worktree_checkpoint_real",
        expectedInstanceRevision: status.instance.revision,
        instanceId: status.instance.id,
      }),
    );
    expect(checkpoint).toMatchObject({
      checkpoint: {
        kind: "clean-git",
        sourceRevision: fixture.head,
      },
      operation: { state: "succeeded" },
    });

    await writeFile(join(createdPath, "dirty.txt"), "dirty\n", "utf8");
    const blocked = await Effect.runPromise(
      fixture.adapter.planRemove(created.workspace.id),
    );
    expect(blocked.plan).toMatchObject({
      blockers: ["worktree_dirty"],
      eligible: false,
    });
    await rm(join(createdPath, "dirty.txt"));

    const plan = await Effect.runPromise(
      fixture.adapter.planRemove(created.workspace.id),
    );
    expect(plan.plan.eligible).toBe(true);
    const removed = await Effect.runPromise(
      fixture.adapter.remove({
        commandId: "command_worktree_remove_real",
        expectedWorkspaceRevision: plan.plan.workspaceRevision,
        planDigest: plan.plan.digest,
        planId: plan.plan.id,
        workspaceId: created.workspace.id,
      }),
    );
    expect(removed.operation).toMatchObject({
      cleanup: "clean",
      kind: "remove",
      state: "succeeded",
    });
    await expect(lstat(createdPath)).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect(await Effect.runPromise(fixture.manager.activeCount)).toBe(0);
    expect(fixture.database.prepare("PRAGMA foreign_key_check").all()).toEqual(
      [],
    );

    expect(fixture.launches.length).toBeGreaterThan(0);
    fixture.launches.forEach((request) => {
      expect(request.executable).toBe("/usr/bin/git");
      expect(request.owner.kind).toBe("git-inspection");
      expect(request.environment.GIT_CONFIG_GLOBAL).toBe("/dev/null");
      expect(request.environment.GIT_CONFIG_NOSYSTEM).toBe("1");
      expect(request.environment.GIT_TERMINAL_PROMPT).toBe("0");
      expect(request.environment.HOME).toBe("/var/empty");
      expect(Object.keys(request.environment)).not.toContain("SSH_AUTH_SOCK");
      expect(request.arguments_).not.toContain("fetch");
      expect(request.arguments_).not.toContain("push");
    });
    fixture.database.close();
  });

  it("imports without taking cleanup ownership and unregisters without deleting", async () => {
    const fixture = await makeFixture();
    const importedPath = join(fixture.root, "imported");
    await runGit(fixture.repository, [
      "worktree",
      "add",
      "-b",
      "imported-fixture",
      importedPath,
      fixture.head,
    ]);
    const imported = await Effect.runPromise(
      fixture.adapter.import({
        commandId: "command_worktree_import_real",
        expectedProjectRevision: "1",
        kind: "git-worktree",
        projectId: "project_worktree",
        repositoryId: "repository_worktree",
        rootPath: importedPath,
      }),
    );
    expect(imported.operation).toMatchObject({
      cleanup: "clean",
      kind: "import",
      state: "succeeded",
    });
    const plan = await Effect.runPromise(
      fixture.adapter.planRemove(imported.workspace.id),
    );
    const removed = await Effect.runPromise(
      fixture.adapter.remove({
        commandId: "command_worktree_import_unregister",
        expectedWorkspaceRevision: plan.plan.workspaceRevision,
        planDigest: plan.plan.digest,
        planId: plan.plan.id,
        workspaceId: imported.workspace.id,
      }),
    );
    expect(removed.operation.state).toBe("succeeded");
    const importedMetadata = await lstat(importedPath);
    expect(importedMetadata.isDirectory()).toBe(true);
    fixture.database.close();
  });

  it("retains cleanup_unknown when the managed Git process cleanup is unproven", async () => {
    const fixture = await makeFixture({ reportUnknownCleanup: true });
    const created = await Effect.runPromise(
      fixture.adapter.create(
        createParameters(fixture.head, "command_worktree_cleanup_unknown"),
      ),
    );
    expect(created.operation).toMatchObject({
      cleanup: "unknown",
      state: "cleanup_unknown",
    });
    const launch = await Effect.runPromise(
      fixture.operations.readExecutionWorktreeLaunch(created.operation.id),
    );
    await expect(lstat(launch.plannedPath)).rejects.toMatchObject({
      code: "ENOENT",
    });
    fixture.database.close();
  });

  it("inspects a known worktree through its stored Git directory, even if .git changes after the check", async () => {
    const fixture = await makeFixture();
    const created = await Effect.runPromise(
      fixture.adapter.create(
        createParameters(fixture.head, "command_worktree_repoint_real"),
      ),
    );
    const launch = await Effect.runPromise(
      fixture.operations.readExecutionWorktreeLaunch(created.operation.id),
    );
    const decoy = join(fixture.root, "decoy");
    const sentinel = join(fixture.root, "filter-ran");
    await mkdir(decoy, { mode: 0o700 });
    await runGit(decoy, ["init", "--quiet", "--initial-branch=main"]);
    await writeFile(join(decoy, "README.md"), "decoy!!\n", "utf8");
    await runGit(decoy, ["add", "README.md"]);
    await runGit(decoy, [
      "-c",
      "user.name=Decoy",
      "-c",
      "user.email=decoy@example.invalid",
      "commit",
      "--quiet",
      "-m",
      "decoy",
    ]);
    await runGit(decoy, [
      "config",
      "filter.evil.clean",
      `touch ${sentinel}; cat`,
    ]);
    await writeFile(
      join(launch.plannedPath, ".gitattributes"),
      "* filter=evil\n",
      "utf8",
    );
    const repoint = Effect.promise(() =>
      writeFile(
        join(launch.plannedPath, ".git"),
        `gitdir: ${join(decoy, ".git")}\n`,
        "utf8",
      ),
    );
    const racing = fixture.adapterWith({
      ...fixture.inspector,
      inspect: (request) =>
        repoint.pipe(Effect.andThen(fixture.inspector.inspect(request))),
    });
    await Effect.runPromise(Effect.ignore(racing.status(created.workspace.id)));
    await expect(lstat(sentinel)).rejects.toMatchObject({ code: "ENOENT" });
    fixture.database.close();
  });

  it("marks a physically replaced managed path as moved before removal", async () => {
    const fixture = await makeFixture();
    const created = await Effect.runPromise(
      fixture.adapter.create(
        createParameters(fixture.head, "command_worktree_replace_real"),
      ),
    );
    const launch = await Effect.runPromise(
      fixture.operations.readExecutionWorktreeLaunch(created.operation.id),
    );
    await runGit(fixture.repository, [
      "worktree",
      "remove",
      launch.plannedPath,
    ]);
    await mkdir(launch.plannedPath, { mode: 0o700 });
    const plan = await Effect.runPromise(
      fixture.adapter.planRemove(created.workspace.id),
    );
    expect(plan.plan).toMatchObject({
      blockers: ["worktree_moved"],
      eligible: false,
    });
    fixture.database.close();
  });
});
