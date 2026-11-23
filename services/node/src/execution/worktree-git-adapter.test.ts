import { execFile as execFileCallback } from "node:child_process";
import {
  lstat,
  mkdir,
  mkdtemp,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";

import { Effect, Layer, Semaphore } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import { RepositoryInspector } from "../project-workspace/repository/index.js";
import type { ProcessResourceLaunchRequest } from "../runtime/process/resource/contract/index.js";
import {
  makeTestProcessResourceManager,
  ProcessResourceManager,
} from "../runtime/process/resource/index.js";
import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../storage/schema/index.js";
import { seedSessionTestProject } from "../testing/database.js";

import { makeExecutionDatabaseOperations } from "./storage/index.js";
import {
  executionWorktreeGitAdapterInternals,
  makeExecutionWorktreeGitAdapter,
} from "./worktree-git-adapter.js";

const execFile = promisify(execFileCallback);
const recordedAt = "2026-08-22T00:00:00.000Z";
const roots: string[] = [];

const fixtureGitEnvironment = (): NodeJS.ProcessEnv => {
  const environment: NodeJS.ProcessEnv = {};
  environment.GIT_CONFIG_GLOBAL = "/dev/null";
  environment.GIT_CONFIG_NOSYSTEM = "1";
  environment.GIT_TERMINAL_PROMPT = "0";
  environment.HOME = "/var/empty";
  environment.LANG = "C";
  environment.LC_ALL = "C";
  environment.PATH = "/usr/bin:/bin:/usr/sbin:/sbin";
  return environment;
};

const runGit = (root: string, arguments_: readonly string[]) =>
  execFile("/usr/bin/git", ["-C", root, ...arguments_], {
    encoding: "utf8",
    env: fixtureGitEnvironment(),
  });

const makeRepository = async () => {
  const temporaryRoot = await mkdtemp(join(tmpdir(), "maia-w2-adapter-"));
  roots.push(temporaryRoot);
  const root = await realpath(temporaryRoot);
  const repository = join(root, "repository");
  await mkdir(repository, { mode: 0o700 });
  await runGit(repository, ["init", "--initial-branch=main"]);
  await writeFile(join(repository, "README.md"), "fixture\n", "utf8");
  await runGit(repository, ["add", "README.md"]);
  await runGit(repository, [
    "-c",
    "user.name=Maia Test",
    "-c",
    "user.email=maia@example.invalid",
    "commit",
    "-m",
    "fixture",
  ]);
  const revision = await runGit(repository, ["rev-parse", "HEAD"]);
  const head = revision.stdout.trim();
  return { head, repository, root };
};

const makeDatabase = async (repository: string) => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, LATEST_SCHEMA_VERSION, recordedAt);
  const rootMetadata = await lstat(repository, { bigint: true });
  const common = join(repository, ".git");
  const commonMetadata = await lstat(common, { bigint: true });
  seedSessionTestProject(database, "project_worktree", {
    name: "Worktree",
    recordedAt,
  });
  database
    .prepare(
      `INSERT INTO repositories(
        repository_id, project_id, name, location_id, root_path, root_path_key,
        root_device, root_inode, git_common_directory,
        git_common_directory_key, git_common_device, git_common_inode,
        vcs, revision, created_at, updated_at
      ) VALUES (
        'repository_worktree', 'project_worktree', 'Worktree',
        'location_worktree_main', ?, ?, ?, ?, ?, ?, ?, ?,
        'git', 1, ?, ?
      )`,
    )
    .run(
      repository,
      repository,
      rootMetadata.dev.toString(),
      rootMetadata.ino.toString(),
      common,
      common,
      commonMetadata.dev.toString(),
      commonMetadata.ino.toString(),
      recordedAt,
      recordedAt,
    );
  return database;
};

const makeFixture = async (options?: {
  readonly reportUnknownCleanup?: boolean;
}) => {
  const repository = await makeRepository();
  const launches: ProcessResourceLaunchRequest[] = [];
  const processFixture = makeTestProcessResourceManager({
    admitRequest: (request) => {
      launches.push(request);
      return Effect.succeed(request);
    },
    reportUnknownCleanup: options?.reportUnknownCleanup ?? false,
  });
  const manager =
    options?.reportUnknownCleanup === true
      ? {
          ...processFixture.manager,
          spawn: (request: ProcessResourceLaunchRequest) =>
            processFixture.manager.spawn(request).pipe(
              Effect.map((managed) =>
                managed.control === "process"
                  ? {
                      ...managed,
                      terminate: Effect.succeed({
                        reason: "cleanup_unknown" as const,
                        state: "unknown" as const,
                      }),
                    }
                  : managed,
              ),
            ),
        }
      : processFixture.manager;
  const inspector = await Effect.runPromise(
    Effect.gen(function* () {
      return yield* RepositoryInspector;
    }).pipe(
      Effect.provide(
        RepositoryInspector.layer.pipe(
          Layer.provide(
            Layer.succeed(
              ProcessResourceManager,
              ProcessResourceManager.of(manager),
            ),
          ),
        ),
      ),
    ),
  );
  const database = await makeDatabase(repository.repository);
  const semaphore = Effect.runSync(Semaphore.make(1));
  const operations = makeExecutionDatabaseOperations(database, semaphore);
  const adapter = makeExecutionWorktreeGitAdapter({
    database: operations,
    inspector,
    manager,
  });
  return {
    adapter,
    /** The same adapter over an inspector the test wraps. */
    adapterWith: (wrapped: typeof inspector) =>
      makeExecutionWorktreeGitAdapter({
        database: operations,
        inspector: wrapped,
        manager,
      }),
    database,
    inspector,
    launches,
    manager,
    operations,
    ...repository,
  };
};

const createParameters = (head: string, commandId: string) => ({
  baseRevision: head,
  commandId,
  expectedProjectRevision: "1",
  kind: "git-worktree" as const,
  projectId: "project_worktree",
  repositoryId: "repository_worktree",
});

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { force: true, recursive: true })),
  );
});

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
