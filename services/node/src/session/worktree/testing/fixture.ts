import { execFile as execFileCallback } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { Effect, FileSystem, Layer } from "effect";

import { makeExecutionWorktreeGitAdapter } from "../../../execution/index.js";
import { RepositoryInspector } from "../../../project-workspace/repository/index.js";
import { projectWorkspaceRequestDigest } from "../../../project-workspace/storage/index.js";
import type { NodeRuntimeError } from "../../../runtime/errors/index.js";
import type { ProcessResourceLaunchRequest } from "../../../runtime/process/resource/contract/index.js";
import {
  makeTestProcessResourceManager,
  ProcessResourceManager,
  type ProcessResourceManagerService,
} from "../../../runtime/process/resource/index.js";
import {
  nodeDatabaseInternals,
  type NodeDatabaseResource,
} from "../../../storage/database/index.js";
import { grantConnectionToProject } from "../../../testing/connection-access.js";
import { makeSessionWorktreeService } from "../service.js";
import { makeSessionWorktreeSetupRunner } from "../setup.js";

const execFile = promisify(execFileCallback);

type TestProcessAdmission = (
  request: ProcessResourceLaunchRequest,
) => Effect.Effect<ProcessResourceLaunchRequest, NodeRuntimeError>;

export const actorId = "actor_local_user";

const gitEnvironment = Object.fromEntries([
  ["GIT_CONFIG_GLOBAL", "/dev/null"],
  ["GIT_CONFIG_NOSYSTEM", "1"],
  ["GIT_TERMINAL_PROMPT", "0"],
  ["HOME", "/var/empty"],
  ["LANG", "C"],
  ["LC_ALL", "C"],
  ["PATH", "/usr/bin:/bin:/usr/sbin:/sbin"],
]);

/** Git for fixtures, isolated from the user's configuration. */
export const runGit = async (
  root: string,
  arguments_: readonly string[],
): Promise<string> => {
  const result = await execFile("/usr/bin/git", ["-C", root, ...arguments_], {
    encoding: "utf8",
    env: gitEnvironment,
  });
  return result.stdout;
};

const commitAll = (repository: string, message: string) =>
  runGit(repository, [
    "-c",
    "user.name=Maia Test",
    "-c",
    "user.email=maia@example.invalid",
    "commit",
    "--quiet",
    "-m",
    message,
  ]);

/** Repository files as path and content pairs. */
export type RepositoryFiles = readonly (readonly [string, string])[];

/** A real repository with committed files and, beside them, ignored ones. */
export const makeRepository = async (input: {
  readonly committed: RepositoryFiles;
  readonly ignored?: RepositoryFiles;
  readonly root: string;
}): Promise<{ readonly head: string; readonly repository: string }> => {
  const repository = join(input.root, "app");
  await mkdir(repository, { mode: 0o700 });
  await runGit(repository, ["init", "--quiet", "--initial-branch=main"]);
  await writeFiles(repository, input.committed);
  await runGit(repository, ["add", "--all"]);
  await commitAll(repository, "fixture");
  await writeFiles(repository, input.ignored ?? []);
  const head = await runGit(repository, ["rev-parse", "HEAD"]);
  return { head: head.trim(), repository };
};

export const writeFiles = async (
  root: string,
  files: RepositoryFiles,
): Promise<void> => {
  await Promise.all(
    files.map(async ([path, content]) => {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), content, "utf8");
    }),
  );
};

export const makeRoot = async (): Promise<string> =>
  realpath(await mkdtemp(join(tmpdir(), "maia-s5-")));

export const removeRoot = (root: string): Promise<void> =>
  rm(root, { force: true, recursive: true });

const acquireDatabase = (root: string) =>
  Effect.runPromise(
    nodeDatabaseInternals.acquireAtVersion(
      {
        connectionDescriptorPath: join(root, "connection.json"),
        credentialPath: join(root, "auth.token"),
        databasePath: join(root, "maia.sqlite"),
        endpointAddress: join(root, "node.sock"),
        lockPath: join(root, "instance.lock"),
        observabilityPath: join(root, "events.ndjson"),
        profile: "test",
        runtimeDirectory: join(root, "state"),
        stateDirectory: join(root, "state"),
        transport: "unix",
      },
      nodeDatabaseInternals.latestSchemaVersion,
    ),
  );

const registerRepository = async (
  database: NodeDatabaseResource,
  inspector: RepositoryInspector["Service"],
  repository: string,
) => {
  const inspected = await Effect.runPromise(
    inspector.inspect({
      owner: { commandId: "command_fixture_inspect", kind: "git-inspection" },
      rootPath: repository,
    }),
  );
  const parameters = {
    commandId: "command_fixture_register",
    expectedRevision: "0" as const,
    name: "App",
    rootPath: repository,
  };
  return Effect.runPromise(
    database.registerProject({
      actorId,
      inspected,
      parameters,
      requestDigest: projectWorkspaceRequestDigest({
        method: "project.register",
        parameters,
      }),
      verifyRepositoryIdentity: inspector.revalidate(inspected),
    }),
  );
};

const createConnection = async (
  database: NodeDatabaseResource,
  projectId: string,
) => {
  const result = await Effect.runPromise(
    database.executeConnectionRequest(actorId, {
      method: "connection.create",
      parameters: {
        commandId: "command_fixture_connection",
        configRootKind: "maia-managed",
        executor: "codex-cli",
        maxConcurrentSessions: 16,
        name: "coder",
      },
    }),
  );
  if (!("connection" in result)) throw new Error("Connection missing.");
  const { connectionId } = result.connection;
  await Effect.runPromise(
    grantConnectionToProject(database, { actorId, connectionId, projectId }),
  );
  return connectionId;
};

const fileSystemService = Effect.runSync(
  FileSystem.FileSystem.pipe(Effect.provide(NodeFileSystem.layer)),
);

const makeInspector = (manager: ProcessResourceManagerService) =>
  Effect.runPromise(
    RepositoryInspector.pipe(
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

const setupRunner = (manager: ProcessResourceManagerService) =>
  makeSessionWorktreeSetupRunner({
    environment: Object.fromEntries([["PATH", "/usr/bin:/bin"]]),
    fileSystem: fileSystemService,
    manager,
  });

const makeService = (input: {
  readonly database: NodeDatabaseResource;
  readonly inspector: RepositoryInspector["Service"];
  readonly manager: ProcessResourceManagerService;
  readonly root: string;
  readonly setup?: boolean;
}) =>
  makeSessionWorktreeService({
    database: input.database,
    fileSystem: fileSystemService,
    inspector: input.inspector,
    manager: input.manager,
    nodePrivateRoot: join(input.root, "state"),
    pruneDelayMilliseconds: 0,
    ...(input.setup === false ? {} : { setup: setupRunner(input.manager) }),
    worktrees: makeExecutionWorktreeGitAdapter(input),
  });

/**
 * A Node in miniature for coding Sessions: real SQLite, real Git, real
 * worktrees and real processes; `setup: false` leaves Project commands
 * unadmitted, as a Node without that authority does.
 */
export const makeCodingFixture = async (input: {
  /** Admits, or fails, each process launch: a fault injected at a real boundary. */
  readonly admitRequest?: TestProcessAdmission;
  readonly committed: RepositoryFiles;
  readonly ignored?: RepositoryFiles;
  readonly root: string;
  readonly setup?: boolean;
}) => {
  const { head, repository } = await makeRepository(input);
  const { manager } = makeTestProcessResourceManager(
    input.admitRequest === undefined
      ? undefined
      : { admitRequest: input.admitRequest },
  );
  const [inspector, database] = await Promise.all([
    makeInspector(manager),
    acquireDatabase(input.root),
  ]);
  const registered = await registerRepository(database, inspector, repository);
  const service = makeService({ database, inspector, manager, ...input });
  return {
    connectionId: await createConnection(database, registered.project.id),
    database,
    head,
    inspector,
    release: () => Effect.runPromise(database.release.pipe(Effect.orDie)),
    repository,
    service,
    workspaceId: registered.workspace.id,
  };
};
