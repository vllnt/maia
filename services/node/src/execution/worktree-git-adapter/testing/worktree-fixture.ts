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
import { promisify } from "node:util";

import { Effect, Layer, Semaphore } from "effect";

import { RepositoryInspector } from "../../../project-workspace/repository/index.js";
import type { ProcessResourceLaunchRequest } from "../../../runtime/process/resource/contract/index.js";
import {
  makeTestProcessResourceManager,
  ProcessResourceManager,
} from "../../../runtime/process/resource/index.js";
import {
  makeMigratedTestDatabase,
  seedSessionTestProject,
} from "../../../testing/database/index.js";
import { makeExecutionDatabaseOperations } from "../../storage/index.js";
import { makeExecutionWorktreeGitAdapter } from "../adapter.js";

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

export const runGit = (root: string, arguments_: readonly string[]) =>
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

const insertRepositorySql = `INSERT INTO repositories(
        repository_id, project_id, name, location_id, root_path, root_path_key,
        root_device, root_inode, git_common_directory,
        git_common_directory_key, git_common_device, git_common_inode,
        vcs, revision, created_at, updated_at
      ) VALUES (
        'repository_worktree', 'project_worktree', 'Worktree',
        'location_worktree_main', ?, ?, ?, ?, ?, ?, ?, ?,
        'git', 1, ?, ?
      )`;

const makeDatabase = async (repository: string) => {
  const database = makeMigratedTestDatabase(recordedAt);
  const rootMetadata = await lstat(repository, { bigint: true });
  const common = join(repository, ".git");
  const commonMetadata = await lstat(common, { bigint: true });
  seedSessionTestProject(database, "project_worktree", {
    name: "Worktree",
    recordedAt,
  });
  database
    .prepare(insertRepositorySql)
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

type TestProcessManager = ReturnType<
  typeof makeTestProcessResourceManager
>["manager"];

const withUnknownCleanup = (manager: TestProcessManager) => ({
  ...manager,
  spawn: (request: ProcessResourceLaunchRequest) =>
    manager.spawn(request).pipe(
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
});

const makeManager = (reportUnknownCleanup: boolean) => {
  const launches: ProcessResourceLaunchRequest[] = [];
  const processFixture = makeTestProcessResourceManager({
    admitRequest: (request) => {
      launches.push(request);
      return Effect.succeed(request);
    },
    reportUnknownCleanup,
  });
  return {
    launches,
    manager: reportUnknownCleanup
      ? withUnknownCleanup(processFixture.manager)
      : processFixture.manager,
  };
};

const makeInspector = (manager: ReturnType<typeof makeManager>["manager"]) =>
  Effect.runPromise(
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

export const makeFixture = async (options?: {
  readonly reportUnknownCleanup?: boolean;
}) => {
  const repository = await makeRepository();
  const { launches, manager } = makeManager(
    options?.reportUnknownCleanup ?? false,
  );
  const inspector = await makeInspector(manager);
  const database = await makeDatabase(repository.repository);
  const semaphore = Effect.runSync(Semaphore.make(1));
  const operations = makeExecutionDatabaseOperations(database, semaphore);
  /** The same adapter over an inspector the test wraps. */
  const adapterWith = (wrapped: typeof inspector) =>
    makeExecutionWorktreeGitAdapter({
      database: operations,
      inspector: wrapped,
      manager,
    });
  return {
    adapter: adapterWith(inspector),
    adapterWith,
    database,
    inspector,
    launches,
    manager,
    operations,
    ...repository,
  };
};

export const createParameters = (head: string, commandId: string) => ({
  baseRevision: head,
  commandId,
  expectedProjectRevision: "1",
  kind: "git-worktree" as const,
  projectId: "project_worktree",
  repositoryId: "repository_worktree",
});

/** Removes the temporary roots a fixture made; call it from `afterEach`. */
export const removeFixtureRoots = async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { force: true, recursive: true })),
  );
};
